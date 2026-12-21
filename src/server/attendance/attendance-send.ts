import { createHash, randomUUID } from "node:crypto";

import { plainTextToHtml } from "@/src/lib/attendance-templates";
import { prisma } from "@/src/server/db/client";
import {
  getEmailDeliveryMode,
  mailer as defaultMailer,
  type EmailDeliveryMode,
  type Mailer,
} from "@/src/server/email/mailer";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";
import {
  loadAttendanceMonths,
  parseAttendancePeriod,
  saveAttendanceSnapshot,
  type AttendanceRequestMetadata,
} from "./attendance";
import { getAttendanceXlsxLabels } from "./attendance-labels";
import { hashAttendanceMonth } from "./attendance-month";
import { attendanceFilename, writeAttendanceWorkbook } from "./attendance-xlsx";
import {
  getPayrollSettings,
  isPlaceholderEmail,
  type PayrollSettingsValue,
} from "./payroll-settings";

/**
 * Sending the attendance record to the accountant (docs/leave-allowance-timesheet-export.md §6).
 *
 * The recipients come only from the payroll settings, never from the request: the workbook holds
 * sick-leave days, so it may go only where an admin configured it to go. The request carries the
 * hash of what the admin was looking at; a record that changed since is refused, so nothing
 * unreviewed leaves. Each attempt is one `attendance_exports` row with the stored workbook, kept
 * whether the send succeeds or not: a timeout can still have delivered.
 */

export const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const ATTENDANCE_SUBJECT_MAX = 200;
export const ATTENDANCE_BODY_MAX = 5000;

export type AttendanceSendBlocker =
  /** A recipient is still a placeholder such as accountant@example.com. */
  | "placeholderRecipient"
  /** A selected year's public holidays are unknown, so the record would show them as workdays. */
  | "holidaysUnavailable"
  /** Mail goes to the console: nothing would reach the accountant. */
  | "deliveryUnavailable";

export type AttendanceSendErrorCode = "INVALID" | "BLOCKED" | "STALE";

export class AttendanceSendError extends Error {
  constructor(
    readonly code: AttendanceSendErrorCode,
    readonly blockers: AttendanceSendBlocker[] = [],
  ) {
    super(`Attendance send refused: ${code}${blockers.length ? ` (${blockers.join(", ")})` : ""}`);
    this.name = "AttendanceSendError";
  }
}

/** One hash for several months, in month order: what the send dialog promises it showed. */
export function combinedAttendanceHash(monthHashes: readonly string[]) {
  return createHash("sha256").update(monthHashes.join(":")).digest("hex");
}

/**
 * Why the record cannot be sent right now, if at all. `file` delivery only exists outside
 * production (see `getEmailDeliveryMode`), where the e2e suite reads the outbox.
 */
export function attendanceSendBlockers(input: {
  settings: Pick<PayrollSettingsValue, "accountantEmails" | "ccEmails">;
  missingHolidayYears: readonly number[];
  deliveryMode?: EmailDeliveryMode;
}): AttendanceSendBlocker[] {
  const blockers: AttendanceSendBlocker[] = [];
  if ([...input.settings.accountantEmails, ...input.settings.ccEmails].some(isPlaceholderEmail)) {
    blockers.push("placeholderRecipient");
  }
  if (input.missingHolidayYears.length > 0) blockers.push("holidaysUnavailable");
  if ((input.deliveryMode ?? getEmailDeliveryMode()) === "console") {
    blockers.push("deliveryUnavailable");
  }
  return blockers;
}

export type AttendanceSendResult = {
  exportId: string;
  status: "PENDING" | "SENT" | "FAILED";
  /**
   * The idempotency key was already used: this is the earlier attempt, nothing was sent now, and
   * `status` is where that attempt stands (it may have failed, or not have finished).
   */
  duplicate: boolean;
};

export async function sendAttendanceToAccountant(input: {
  year: number;
  months: readonly number[];
  expectedHash: string;
  idempotencyKey: string;
  subject: string;
  body: string;
  actor: { memberId: string; email: string };
  requestMetadata?: AttendanceRequestMetadata;
  deps?: {
    mailer?: Mailer;
    storage?: ObjectStorage;
    deliveryMode?: EmailDeliveryMode;
    now?: () => Date;
  };
}): Promise<AttendanceSendResult> {
  const now = input.deps?.now ?? (() => new Date());
  const period = parseAttendancePeriod(input.year, [...input.months]);
  const subject = input.subject
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  const body = input.body.replace(/\r\n?/g, "\n").trim();
  if (
    !subject ||
    subject.length > ATTENDANCE_SUBJECT_MAX ||
    !body ||
    body.length > ATTENDANCE_BODY_MAX ||
    !input.idempotencyKey
  ) {
    throw new AttendanceSendError("INVALID");
  }

  const earlier = await findByIdempotencyKey(input.idempotencyKey);
  if (earlier) return earlier;

  const [settings, loaded] = await Promise.all([
    getPayrollSettings(),
    loadAttendanceMonths(period),
  ]);
  const blockers = attendanceSendBlockers({
    settings,
    missingHolidayYears: loaded.missingHolidayYears,
    deliveryMode: input.deps?.deliveryMode,
  });
  if (blockers.length > 0) throw new AttendanceSendError("BLOCKED", blockers);

  const monthHashes = loaded.months.map(hashAttendanceMonth);
  const modelHash = combinedAttendanceHash(monthHashes);
  if (modelHash !== input.expectedHash) throw new AttendanceSendError("STALE");

  const filename = attendanceFilename(period.year, period.months);
  const workbook = await writeAttendanceWorkbook({
    months: loaded.months,
    labels: await getAttendanceXlsxLabels(settings.language, settings),
  });

  const storage = input.deps?.storage ?? getObjectStorage();
  const ref = await storage.putObject({
    key: ["attendance-exports", String(period.year), randomUUID(), filename].join("/"),
    body: workbook,
    contentType: XLSX_CONTENT_TYPE,
    byteSize: workbook.byteLength,
    checksumSha256: createHash("sha256").update(workbook).digest("hex"),
  });

  const auditPayload = {
    year: period.year,
    months: period.months,
    recipients: settings.accountantEmails,
    cc: settings.ccEmails,
    subject,
  };
  const auditFor = (exportId: string) => ({
    actorMemberId: input.actor.memberId,
    targetType: "attendance_export",
    targetId: exportId,
    ...input.requestMetadata,
  });

  let exportId: string;
  try {
    exportId = await prisma.$transaction(async (tx) => {
      const document = await tx.document.create({
        data: {
          type: "ATTENDANCE_EXPORT",
          status: "AVAILABLE",
          storageBucket: ref.bucket,
          storageKey: ref.key,
          originalFilename: filename,
          contentType: XLSX_CONTENT_TYPE,
          byteSize: BigInt(workbook.byteLength),
          checksumSha256: createHash("sha256").update(workbook).digest("hex"),
          uploadedByMemberId: input.actor.memberId,
          createdAt: now(),
        },
        select: { id: true },
      });
      const created = await tx.attendanceExport.create({
        data: {
          year: period.year,
          months: period.months,
          recipients: settings.accountantEmails,
          cc: settings.ccEmails,
          subject,
          status: "PENDING",
          idempotencyKey: input.idempotencyKey,
          modelHash,
          documentId: document.id,
          sentByMemberId: input.actor.memberId,
          createdAt: now(),
        },
        select: { id: true },
      });
      // Written before the mail goes out, so a send whose outcome never gets recorded (a crash or
      // a database error right after delivery) still has its attempt in the audit log.
      await tx.auditLog.create({
        data: {
          ...auditFor(created.id),
          action: "attendance_export.send_started",
          after: { ...auditPayload, documentId: document.id },
          createdAt: now(),
        },
      });
      return created.id;
    });
  } catch (error) {
    // Two clicks raced past the lookup above: the other one owns the key and does the sending.
    await storage.deleteObject(ref).catch(() => undefined);
    if (isUniqueViolation(error)) {
      const raced = await findByIdempotencyKey(input.idempotencyKey);
      if (raced) return raced;
    }
    throw error;
  }

  const auditBase = auditFor(exportId);

  let sent: Awaited<ReturnType<Mailer["send"]>>;
  try {
    sent = await (input.deps?.mailer ?? defaultMailer).send({
      to: settings.accountantEmails,
      cc: settings.ccEmails,
      replyTo: input.actor.email,
      subject,
      text: body,
      html: plainTextToHtml(body),
      attachments: [{ filename, contentType: XLSX_CONTENT_TYPE, content: workbook }],
    });
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const finishedAt = now();
    await prisma.$transaction(async (tx) => {
      const failed = await tx.attendanceExport.update({
        where: { id: exportId },
        data: { status: "FAILED", error: message, finishedAt },
        select: { documentId: true },
      });
      await tx.auditLog.create({
        data: {
          ...auditBase,
          action: "attendance_export.send_failed",
          after: { ...auditPayload, documentId: failed.documentId, error: message },
          createdAt: finishedAt,
        },
      });
    });
    console.error("[attendance] Sending the attendance record failed.", error);
    return { exportId, status: "FAILED", duplicate: false };
  }

  // Delivered: from here on a failure must not mark the export FAILED, so it is not caught.
  const finishedAt = now();
  await prisma.$transaction(async (tx) => {
    const done = await tx.attendanceExport.update({
      where: { id: exportId },
      data: { status: "SENT", messageId: sent.messageId, finishedAt },
      select: { documentId: true },
    });
    await tx.auditLog.create({
      data: {
        ...auditBase,
        action: "attendance_export.sent",
        after: { ...auditPayload, documentId: done.documentId, messageId: sent.messageId },
        createdAt: finishedAt,
      },
    });
  });

  // What was sent is what the admin has now seen. Kept apart from the transaction above: the mail
  // is out and recorded, and failing to move the "seen" marker only leaves the change banner up.
  try {
    await prisma.$transaction(async (tx) => {
      for (const [index, month] of loaded.months.entries()) {
        await saveAttendanceSnapshot(tx, {
          month,
          hash: monthHashes[index]!,
          actorMemberId: input.actor.memberId,
          now: finishedAt,
          action: null,
        });
      }
    });
  } catch (error) {
    console.error("[attendance] The sent months could not be marked as seen.", error);
  }
  return { exportId, status: "SENT", duplicate: false };
}

async function findByIdempotencyKey(idempotencyKey: string): Promise<AttendanceSendResult | null> {
  const row = await prisma.attendanceExport.findUnique({
    where: { idempotencyKey },
    select: { id: true, status: true },
  });
  return row ? { exportId: row.id, status: row.status, duplicate: true } : null;
}

function isUniqueViolation(error: unknown) {
  return (error as { code?: unknown } | null)?.code === "P2002";
}

/** A send still PENDING after this long has stopped somewhere between the mail and its record. */
export const ATTENDANCE_SEND_UNRESOLVED_AFTER_MS = 10 * 60 * 1000;

export type AttendanceExportRow = {
  id: string;
  year: number;
  months: number[];
  recipients: string[];
  cc: string[];
  subject: string;
  /** `UNRESOLVED`: PENDING for too long, so whether the mail went out is unknown. */
  status: "PENDING" | "SENT" | "FAILED" | "UNRESOLVED";
  error: string | null;
  sentByName: string;
  createdAt: Date;
  finishedAt: Date | null;
};

/** The send log of a year, newest first. */
export async function listAttendanceExports(
  year: number,
  limit = 20,
  now: Date = new Date(),
): Promise<AttendanceExportRow[]> {
  const rows = await prisma.attendanceExport.findMany({
    where: { year },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      year: true,
      months: true,
      recipients: true,
      cc: true,
      subject: true,
      status: true,
      error: true,
      createdAt: true,
      finishedAt: true,
      sentBy: { select: { displayName: true } },
    },
  });
  return rows.map(({ sentBy, ...row }) => ({
    ...row,
    status:
      row.status === "PENDING" &&
      now.getTime() - row.createdAt.getTime() > ATTENDANCE_SEND_UNRESOLVED_AFTER_MS
        ? "UNRESOLVED"
        : row.status,
    sentByName: sentBy.displayName,
  }));
}

/**
 * The stored workbook of one send, for the admin to see exactly what went out. Opening it is
 * audited like a sick note, since it holds the same kind of data.
 */
export async function createAttendanceExportReadUrl(input: {
  exportId: string;
  actorMemberId: string;
  requestMetadata?: AttendanceRequestMetadata;
  storage?: ObjectStorage;
}) {
  const row = await prisma.attendanceExport.findUnique({
    where: { id: input.exportId },
    select: {
      document: {
        select: { storageBucket: true, storageKey: true, originalFilename: true, deletedAt: true },
      },
    },
  });
  if (!row || row.document.deletedAt) return null;

  await prisma.auditLog.create({
    data: {
      actorMemberId: input.actorMemberId,
      action: "attendance_export.file_read",
      targetType: "attendance_export",
      targetId: input.exportId,
      ...input.requestMetadata,
    },
  });

  return (input.storage ?? getObjectStorage()).getSignedReadUrl({
    bucket: row.document.storageBucket,
    key: row.document.storageKey,
    responseContentDisposition: `attachment; filename="${row.document.originalFilename}"`,
  });
}
