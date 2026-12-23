import { createHash } from "node:crypto";

import { plainTextToHtml, type AttendanceTemplateLanguage } from "@/src/lib/attendance-templates";
import { formatDateRangeLabel } from "@/src/lib/formatting";
import {
  renderSickNoteSubject,
  renderSickNoteTemplate,
  type SickNoteAttachmentMode,
} from "@/src/lib/sick-note-templates";
import {
  getPayrollSettings,
  isPlaceholderEmail,
  type PayrollSettingsValue,
} from "@/src/server/attendance/payroll-settings";
import { prisma } from "@/src/server/db/client";
import {
  getEmailDeliveryMode,
  mailer as defaultMailer,
  type EmailAttachment,
  type EmailDeliveryMode,
  type Mailer,
} from "@/src/server/email/mailer";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";
import { formatDateOnly } from "@/src/server/time-tracking/dates";
import { createZip } from "./zip";

/**
 * A month's sick notes, for the admin: which sick leaves of the month still miss their note, all
 * notes as one zip, and the email that sends them to the accountant.
 *
 * A sick leave belongs to every month it touches, so a leave from 28 December to 5 January is
 * listed, zipped and sent with both months. The notes are health data: every download and every
 * send is audited, and the recipients come only from the payroll settings, never from a request.
 * The send mirrors the attendance record's (`attendance-send.ts`): the request carries a hash of
 * the notes the admin was shown, and a month that changed since is refused rather than sent.
 */

/** Gmail and most providers cap a message at 25 MB after base64, which grows it by a third. */
export const SICK_NOTE_EMAIL_MAX_BYTES = 18 * 1024 * 1024;
/** A download is not an email, but it is still built in memory. */
export const SICK_NOTE_ZIP_MAX_BYTES = 200 * 1024 * 1024;
export const SICK_NOTE_SUBJECT_MAX = 200;
export const SICK_NOTE_BODY_MAX = 5000;
/** A send still PENDING after this long has stopped somewhere between the mail and its record. */
export const SICK_NOTE_SEND_UNRESOLVED_AFTER_MS = 10 * 60 * 1000;

export type SickNoteRequestMetadata = { ipAddress?: string | null; userAgent?: string | null };

export type SickNoteMonthRow = {
  leaveId: string;
  memberId: string;
  memberName: string;
  startDate: string;
  endDate: string;
  note: { documentId: string; filename: string; byteSize: number } | null;
  /** When a successful send of this month last included this note; `null` if never. */
  sentAt: Date | null;
};

export type SickNoteExportSummary = {
  id: string;
  status: "PENDING" | "SENT" | "FAILED" | "UNRESOLVED";
  noteCount: number;
  sentByName: string;
  createdAt: Date;
  finishedAt: Date | null;
  error: string | null;
};

export type SickNoteMonth = {
  year: number;
  month: number;
  /** `YYYY-MM`, the key of the zip route and the send dialog. */
  monthValue: string;
  rows: SickNoteMonthRow[];
  missingCount: number;
  withNoteCount: number;
  /** Notes no successful send of this month has carried yet. */
  unsentCount: number;
  totalBytes: number;
  /** What the send dialog promises it showed: the notes, in order. */
  notesHash: string;
  lastExport: SickNoteExportSummary | null;
};

export function parseSickNoteMonth(value: string): { year: number; month: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
  return { year, month };
}

function monthBounds(year: number, month: number) {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  return { start, end };
}

export function sickNoteNotesHash(documentIds: readonly string[]) {
  return createHash("sha256").update(documentIds.join(":")).digest("hex");
}

const noteSelect = {
  id: true,
  originalFilename: true,
  byteSize: true,
  contentType: true,
  storageBucket: true,
  storageKey: true,
} as const;

async function loadMonthLeaves(year: number, month: number) {
  const { start, end } = monthBounds(year, month);
  const leaves = await prisma.leave.findMany({
    where: {
      type: "SICK",
      deletedAt: null,
      startDate: { lte: end },
      endDate: { gte: start },
      // Their notes were erased, so there is nothing left to collect or send.
      member: { anonymizedAt: null },
    },
    orderBy: [{ startDate: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      memberId: true,
      startDate: true,
      endDate: true,
      member: { select: { firstName: true, lastName: true } },
      attachmentDocument: {
        select: { ...noteSelect, status: true, deletedAt: true },
      },
    },
  });
  return leaves.map((leave) => {
    const document = leave.attachmentDocument;
    const live = document && document.status === "AVAILABLE" && !document.deletedAt;
    return {
      leaveId: leave.id,
      memberId: leave.memberId,
      firstName: leave.member.firstName,
      lastName: leave.member.lastName,
      // Hungarian order, as on the attendance record.
      memberName: `${leave.member.lastName} ${leave.member.firstName}`.trim(),
      startDate: formatDateOnly(leave.startDate),
      endDate: formatDateOnly(leave.endDate),
      document: live ? document : null,
    };
  });
}

type MonthLeave = Awaited<ReturnType<typeof loadMonthLeaves>>[number];

function sortRows<T extends { memberName: string; startDate: string }>(rows: T[]) {
  const collator = new Intl.Collator("hu");
  return rows.sort(
    (a, b) =>
      a.startDate.localeCompare(b.startDate) || collator.compare(a.memberName, b.memberName),
  );
}

/** The month as the dashboard panel and the send dialog show it. */
export async function getSickNoteMonth(
  year: number,
  month: number,
  now: Date = new Date(),
): Promise<SickNoteMonth> {
  const [leaves, exports] = await Promise.all([
    loadMonthLeaves(year, month),
    prisma.sickNoteExport.findMany({
      where: { year, month },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        status: true,
        documentIds: true,
        error: true,
        createdAt: true,
        finishedAt: true,
        sentBy: { select: { displayName: true } },
      },
    }),
  ]);

  const sentAtByDocument = new Map<string, Date>();
  for (const row of exports) {
    if (row.status !== "SENT") continue;
    for (const documentId of row.documentIds) {
      if (!sentAtByDocument.has(documentId)) {
        sentAtByDocument.set(documentId, row.finishedAt ?? row.createdAt);
      }
    }
  }

  const rows: SickNoteMonthRow[] = sortRows(
    leaves.map((leave) => ({
      leaveId: leave.leaveId,
      memberId: leave.memberId,
      memberName: leave.memberName,
      startDate: leave.startDate,
      endDate: leave.endDate,
      note: leave.document
        ? {
            documentId: leave.document.id,
            filename: leave.document.originalFilename,
            byteSize: Number(leave.document.byteSize),
          }
        : null,
      sentAt: leave.document ? (sentAtByDocument.get(leave.document.id) ?? null) : null,
    })),
  );
  const withNote = rows.filter((row) => row.note);
  const last = exports[0];

  return {
    year,
    month,
    monthValue: `${year}-${String(month).padStart(2, "0")}`,
    rows,
    missingCount: rows.length - withNote.length,
    withNoteCount: withNote.length,
    unsentCount: withNote.filter((row) => !row.sentAt).length,
    totalBytes: withNote.reduce((sum, row) => sum + (row.note?.byteSize ?? 0), 0),
    notesHash: sickNoteNotesHash(withNote.map((row) => row.note!.documentId)),
    lastExport: last
      ? {
          id: last.id,
          status:
            last.status === "PENDING" &&
            now.getTime() - last.createdAt.getTime() > SICK_NOTE_SEND_UNRESOLVED_AFTER_MS
              ? "UNRESOLVED"
              : last.status,
          noteCount: last.documentIds.length,
          sentByName: last.sentBy.displayName,
          createdAt: last.createdAt,
          finishedAt: last.finishedAt,
          error: last.error,
        }
      : null,
  };
}

/** The month the dashboard leads with: last month until its payroll is out, then this one. */
export function sickNoteOverviewMonths(today: string) {
  const year = Number.parseInt(today.slice(0, 4), 10);
  const month = Number.parseInt(today.slice(5, 7), 10);
  const previous = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  return [previous, { year, month }];
}

/** ASCII without accents, since some accounting tools still choke on "Kónya_Tamás.pdf". */
function filenamePart(value: string) {
  return (
    value
      .normalize("NFD")
      .replaceAll(/[\u0300-\u036f]/g, "")
      .replaceAll(/[^a-zA-Z0-9-]+/g, "-")
      .replaceAll(/^-+|-+$/g, "") || "x"
  );
}

function extensionOf(filename: string, contentType: string) {
  const match = /\.(pdf|png|jpe?g)$/i.exec(filename);
  if (match) return `.${match[1]!.toLowerCase().replace("jpeg", "jpg")}`;
  if (contentType === "image/png") return ".png";
  if (contentType === "image/jpeg") return ".jpg";
  return ".pdf";
}

/**
 * The name each note travels under: `Kovacs_Anna_2026-12-07_2026-12-11.pdf`, so the accountant can
 * file it without opening it. Two notes with one name get a counter.
 */
export function sickNoteFilenames(
  notes: readonly {
    firstName: string;
    lastName: string;
    startDate: string;
    endDate: string;
    originalFilename: string;
    contentType: string;
  }[],
) {
  const used = new Map<string, number>();
  return notes.map((note) => {
    const base = [
      filenamePart(note.lastName),
      filenamePart(note.firstName),
      note.startDate,
      note.endDate,
    ].join("_");
    const extension = extensionOf(note.originalFilename, note.contentType);
    const seen = used.get(base + extension) ?? 0;
    used.set(base + extension, seen + 1);
    return seen === 0 ? `${base}${extension}` : `${base}-${seen + 1}${extension}`;
  });
}

export function sickNoteZipFilename(year: number, month: number) {
  return `orvosi-igazolasok-${year}-${String(month).padStart(2, "0")}.zip`;
}

async function readNotes(leaves: readonly MonthLeave[], storage: ObjectStorage) {
  const withNotes = sortRows(leaves.filter((leave) => leave.document));
  const names = sickNoteFilenames(
    withNotes.map((leave) => ({
      firstName: leave.firstName,
      lastName: leave.lastName,
      startDate: leave.startDate,
      endDate: leave.endDate,
      originalFilename: leave.document!.originalFilename,
      contentType: leave.document!.contentType,
    })),
  );
  return Promise.all(
    withNotes.map(async (leave, index) => {
      const object = await storage.getObject({
        bucket: leave.document!.storageBucket,
        key: leave.document!.storageKey,
      });
      return {
        leave,
        documentId: leave.document!.id,
        filename: names[index]!,
        contentType: leave.document!.contentType,
        content: object.body,
      };
    }),
  );
}

export class SickNoteError extends Error {
  constructor(
    readonly code: "INVALID" | "BLOCKED" | "STALE" | "EMPTY" | "TOO_LARGE",
    readonly blockers: SickNoteSendBlocker[] = [],
  ) {
    super(`Sick notes refused: ${code}${blockers.length ? ` (${blockers.join(", ")})` : ""}`);
    this.name = "SickNoteError";
  }
}

/** The month's notes as one zip, for the admin to keep or forward by hand. Audited. */
export async function buildSickNoteZip(input: {
  year: number;
  month: number;
  actorMemberId: string;
  requestMetadata?: SickNoteRequestMetadata;
  storage?: ObjectStorage;
}) {
  const leaves = await loadMonthLeaves(input.year, input.month);
  const total = leaves.reduce((sum, leave) => sum + Number(leave.document?.byteSize ?? 0), 0);
  if (!leaves.some((leave) => leave.document)) throw new SickNoteError("EMPTY");
  if (total > SICK_NOTE_ZIP_MAX_BYTES) throw new SickNoteError("TOO_LARGE");

  const notes = await readNotes(leaves, input.storage ?? getObjectStorage());
  const zip = createZip(notes.map((note) => ({ name: note.filename, content: note.content })));

  await prisma.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: "leave.sick_notes_downloaded",
      targetType: "sick_note_month",
      targetId: `${input.year}-${String(input.month).padStart(2, "0")}`,
      after: {
        year: input.year,
        month: input.month,
        documentIds: notes.map((note) => note.documentId),
      },
      ...input.requestMetadata,
    },
  });

  return { filename: sickNoteZipFilename(input.year, input.month), content: zip };
}

export type SickNoteSendBlocker =
  /** A recipient is still a placeholder such as accountant@example.com. */
  | "placeholderRecipient"
  /** Mail goes to the console: nothing would reach the accountant. */
  | "deliveryUnavailable"
  /** The month has no sick note yet. */
  | "noNotes"
  /** The notes together are too large for one email; download the zip instead. */
  | "tooLarge";

export function sickNoteSendBlockers(input: {
  settings: Pick<PayrollSettingsValue, "accountantEmails" | "ccEmails">;
  noteCount: number;
  totalBytes: number;
  deliveryMode?: EmailDeliveryMode;
}): SickNoteSendBlocker[] {
  const blockers: SickNoteSendBlocker[] = [];
  if ([...input.settings.accountantEmails, ...input.settings.ccEmails].some(isPlaceholderEmail)) {
    blockers.push("placeholderRecipient");
  }
  if ((input.deliveryMode ?? getEmailDeliveryMode()) === "console") {
    blockers.push("deliveryUnavailable");
  }
  if (input.noteCount === 0) blockers.push("noNotes");
  if (input.totalBytes > SICK_NOTE_EMAIL_MAX_BYTES) blockers.push("tooLarge");
  return blockers;
}

/** The subject and body the send dialog opens with, from the settings' templates. */
export function draftSickNoteEmail(input: {
  month: Pick<SickNoteMonth, "year" | "month" | "rows">;
  settings: Pick<
    PayrollSettingsValue,
    "sickNoteSubjectTemplate" | "sickNoteBodyTemplate" | "language"
  >;
}) {
  const language: AttendanceTemplateLanguage = input.settings.language;
  const withNotes = input.month.rows.filter((row) => row.note);
  const templateInput = {
    year: input.month.year,
    month: input.month.month,
    language,
    count: withNotes.length,
    lines: withNotes.map(
      (row) => `${row.memberName}: ${formatDateRangeLabel(row.startDate, row.endDate, language)}`,
    ),
  };
  return {
    subject: renderSickNoteSubject(input.settings.sickNoteSubjectTemplate, templateInput),
    body: renderSickNoteTemplate(input.settings.sickNoteBodyTemplate, templateInput).trim(),
  };
}

export type SickNoteSendResult = {
  exportId: string;
  status: "PENDING" | "SENT" | "FAILED";
  /** The idempotency key was already used: nothing was sent now, this is the earlier attempt. */
  duplicate: boolean;
};

export async function sendSickNotesToAccountant(input: {
  year: number;
  month: number;
  expectedHash: string;
  idempotencyKey: string;
  subject: string;
  body: string;
  actor: { memberId: string; email: string };
  requestMetadata?: SickNoteRequestMetadata;
  deps?: {
    mailer?: Mailer;
    storage?: ObjectStorage;
    deliveryMode?: EmailDeliveryMode;
    now?: () => Date;
  };
}): Promise<SickNoteSendResult> {
  const now = input.deps?.now ?? (() => new Date());
  const subject = input.subject
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  const body = input.body.replace(/\r\n?/g, "\n").trim();
  if (
    !parseSickNoteMonth(`${input.year}-${String(input.month).padStart(2, "0")}`) ||
    !subject ||
    subject.length > SICK_NOTE_SUBJECT_MAX ||
    !body ||
    body.length > SICK_NOTE_BODY_MAX ||
    !input.idempotencyKey
  ) {
    throw new SickNoteError("INVALID");
  }

  const earlier = await findByIdempotencyKey(input.idempotencyKey);
  if (earlier) return earlier;

  const [settings, leaves] = await Promise.all([
    getPayrollSettings(),
    loadMonthLeaves(input.year, input.month),
  ]);
  const ordered = sortRows(leaves.filter((leave) => leave.document));
  const documentIds = ordered.map((leave) => leave.document!.id);
  const blockers = sickNoteSendBlockers({
    settings,
    noteCount: ordered.length,
    totalBytes: ordered.reduce((sum, leave) => sum + Number(leave.document!.byteSize), 0),
    deliveryMode: input.deps?.deliveryMode,
  });
  if (blockers.length > 0) throw new SickNoteError("BLOCKED", blockers);
  if (sickNoteNotesHash(documentIds) !== input.expectedHash) throw new SickNoteError("STALE");

  const notes = await readNotes(ordered, input.deps?.storage ?? getObjectStorage());
  const mode: SickNoteAttachmentMode = settings.sickNoteAttachmentMode;
  const attachments: EmailAttachment[] =
    mode === "zip"
      ? [
          {
            filename: sickNoteZipFilename(input.year, input.month),
            contentType: "application/zip",
            content: createZip(
              notes.map((note) => ({ name: note.filename, content: note.content })),
            ),
          },
        ]
      : notes.map((note) => ({
          filename: note.filename,
          contentType: note.contentType,
          content: note.content,
        }));

  const auditPayload = {
    year: input.year,
    month: input.month,
    recipients: settings.accountantEmails,
    cc: settings.ccEmails,
    subject,
    attachmentMode: mode,
    documentIds,
  };
  const auditFor = (exportId: string) => ({
    actorMemberId: input.actor.memberId,
    targetType: "sick_note_export",
    targetId: exportId,
    ...input.requestMetadata,
  });

  let exportId: string;
  try {
    exportId = await prisma.$transaction(async (tx) => {
      const created = await tx.sickNoteExport.create({
        data: {
          year: input.year,
          month: input.month,
          recipients: settings.accountantEmails,
          cc: settings.ccEmails,
          subject,
          attachmentMode: mode,
          leaveIds: ordered.map((leave) => leave.leaveId),
          documentIds,
          status: "PENDING",
          idempotencyKey: input.idempotencyKey,
          sentByMemberId: input.actor.memberId,
          createdAt: now(),
        },
        select: { id: true },
      });
      // Before the mail goes out, so an attempt whose outcome never gets recorded is still audited.
      await tx.auditLog.create({
        data: {
          ...auditFor(created.id),
          action: "sick_note_export.send_started",
          after: auditPayload,
          createdAt: now(),
        },
      });
      return created.id;
    });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "P2002") {
      const raced = await findByIdempotencyKey(input.idempotencyKey);
      if (raced) return raced;
    }
    throw error;
  }

  let sent: Awaited<ReturnType<Mailer["send"]>>;
  try {
    sent = await (input.deps?.mailer ?? defaultMailer).send({
      to: settings.accountantEmails,
      cc: settings.ccEmails,
      replyTo: input.actor.email,
      subject,
      text: body,
      html: plainTextToHtml(body),
      attachments,
    });
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const finishedAt = now();
    await prisma.$transaction(async (tx) => {
      await tx.sickNoteExport.update({
        where: { id: exportId },
        data: { status: "FAILED", error: message, finishedAt },
      });
      await tx.auditLog.create({
        data: {
          ...auditFor(exportId),
          action: "sick_note_export.send_failed",
          after: { ...auditPayload, error: message },
          createdAt: finishedAt,
        },
      });
    });
    console.error("[sick-notes] Sending the sick notes failed.", error);
    return { exportId, status: "FAILED", duplicate: false };
  }

  // Delivered: from here on a failure must not mark the export FAILED, so it is not caught.
  const finishedAt = now();
  await prisma.$transaction(async (tx) => {
    await tx.sickNoteExport.update({
      where: { id: exportId },
      data: { status: "SENT", messageId: sent.messageId, finishedAt },
    });
    await tx.auditLog.create({
      data: {
        ...auditFor(exportId),
        action: "sick_note_export.sent",
        after: { ...auditPayload, messageId: sent.messageId },
        createdAt: finishedAt,
      },
    });
  });
  return { exportId, status: "SENT", duplicate: false };
}

async function findByIdempotencyKey(idempotencyKey: string): Promise<SickNoteSendResult | null> {
  const row = await prisma.sickNoteExport.findUnique({
    where: { idempotencyKey },
    select: { id: true, status: true },
  });
  return row ? { exportId: row.id, status: row.status, duplicate: true } : null;
}

/** For the dashboard: today's two months, the earlier first. */
export async function getSickNoteOverview(today: string, now: Date = new Date()) {
  return Promise.all(
    sickNoteOverviewMonths(today).map(({ year, month }) => getSickNoteMonth(year, month, now)),
  );
}
