import { prisma } from "@/src/server/db/client";
import { Prisma } from "@/src/server/db/generated/client";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage/object-storage";

import { anonymizeContracts, countKeptContracts } from "./anonymize-contracts";
import { MemberLifecycleError, type MemberLifecycleInput } from "./lifecycle";
import { buildPseudonym, scrubJson, scrubText, type ScrubTarget } from "./personal-data-scrub";

/**
 * GDPR erasure of an archived member, by anonymization. Hours, timesheets, amounts and the fact of
 * leave stay on the same member row, which from then on is only a numbered pseudonym; nothing
 * links the number back to a name. Sign-in data, contact data, the picture, sick notes (health
 * data) and personal notes are deleted, and the name is replaced in stored snapshots and logs.
 *
 * Payslips, contractor invoices, finished orders and amendments stay, as records, and still show the name inside
 * the file. `docs/domain-model.md` lists everything this does not reach.
 */

/** Scanning the logs of several years can outlast Prisma's five-second default. */
const TRANSACTION_TIMEOUT_MS = 120_000;

export type AnonymizationPreview = {
  sickNotes: number;
  /** Sick notes no successful send to the accountant has carried. */
  unsentSickNotes: number;
  payslips: number;
  invoices: number;
  /** Finished and signed subcontractor orders and employment contract amendments. */
  contracts: number;
};

type Client = Prisma.TransactionClient;

export async function getAnonymizationPreview(memberId: string): Promise<AnonymizationPreview> {
  await requireAnonymizable(prisma, memberId);
  const [notes, payslips, invoices, contracts] = await Promise.all([
    listSickNotes(prisma, memberId),
    prisma.document.count({
      where: { ownerMemberId: memberId, type: "PAYSLIP", deletedAt: null },
    }),
    prisma.document.count({
      where: { ownerMemberId: memberId, type: "CONTRACTOR_INVOICE", deletedAt: null },
    }),
    countKeptContracts(prisma, memberId),
  ]);
  const live = notes.filter((note) => !note.deletedAt);
  return {
    sickNotes: live.length,
    unsentSickNotes: await countUnsent(
      prisma,
      live.map((note) => note.id),
    ),
    payslips,
    invoices,
    contracts,
  };
}

export async function anonymizeMember(
  input: MemberLifecycleInput & {
    /** The admin saw that some sick notes never went to the accountant. */
    acceptUnsentSickNotes: boolean;
  },
  deps: { storage?: ObjectStorage; now?: Date } = {},
) {
  const now = deps.now ?? new Date();
  const member = await requireAnonymizable(prisma, input.memberId);
  const notes = await listSickNotes(prisma, member.id);
  const unsent = await countUnsent(
    prisma,
    notes.filter((note) => !note.deletedAt).map((note) => note.id),
  );
  if (unsent > 0 && !input.acceptUnsentSickNotes) {
    throw new MemberLifecycleError("Some sick notes have not been sent to the accountant yet.");
  }

  // Files first: if storage fails nothing else has changed and the admin can retry, while the other
  // order could leave a sick note behind that no row points to.
  const files = notes.map((note) => ({ bucket: note.storageBucket, key: note.storageKey }));
  if (member.avatarStorageBucket && member.avatarStorageKey) {
    files.push({ bucket: member.avatarStorageBucket, key: member.avatarStorageKey });
  }
  if (files.length > 0) {
    const storage = deps.storage ?? getObjectStorage();
    for (const file of files) await storage.deleteObject(file);
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM members WHERE id = ${member.id}::uuid FOR UPDATE`;
      const current = await requireAnonymizable(tx, member.id);

      const last = await tx.member.aggregate({ _max: { anonymousNumber: true } });
      const anonymousNumber = (last._max.anonymousNumber ?? 0) + 1;
      const pseudonym = buildPseudonym(anonymousNumber);
      const identities = await collectIdentities(tx, current);
      const target: ScrubTarget = {
        memberId: current.id,
        pseudonym,
        ...identities,
        namesakes: await findNamesakes(tx, current.id, identities.names),
      };

      await tx.member.update({
        where: { id: current.id },
        data: {
          firstName: pseudonym.firstName,
          lastName: pseudonym.lastName,
          displayName: pseudonym.displayName,
          email: pseudonym.email,
          authUserId: null,
          avatarStorageBucket: null,
          avatarStorageKey: null,
          avatarContentType: null,
          avatarByteSize: null,
          avatarUpdatedAt: null,
          lastSignInAt: null,
          anonymizedAt: now,
          anonymousNumber,
        },
      });

      await deleteAccessData(tx, current, target);
      await deletePersonalRecords(tx, current.id, target);
      const scrubbed = await scrubStoredJson(tx, target);

      await tx.auditLog.create({
        data: {
          actorMemberId: input.actorMemberId,
          action: "member.anonymized",
          targetType: "member",
          targetId: current.id,
          after: { anonymousNumber, deletedSickNotes: notes.length, scrubbedRecords: scrubbed },
        },
      });

      return { memberId: current.id, displayName: pseudonym.displayName };
    },
    { timeout: TRANSACTION_TIMEOUT_MS, maxWait: 10_000 },
  );
}

async function requireAnonymizable(tx: Client, memberId: string) {
  const member = await tx.member.findUnique({
    where: { id: memberId },
    select: {
      id: true,
      authUserId: true,
      email: true,
      firstName: true,
      lastName: true,
      displayName: true,
      avatarStorageBucket: true,
      avatarStorageKey: true,
      deletedAt: true,
      anonymizedAt: true,
    },
  });
  if (!member) throw new MemberLifecycleError("Member does not exist.");
  if (member.anonymizedAt) throw new MemberLifecycleError("This member is already anonymized.");
  if (!member.deletedAt) {
    throw new MemberLifecycleError("Only archived members can be anonymized.");
  }
  return member;
}

type AnonymizableMember = Awaited<ReturnType<typeof requireAnonymizable>>;

function listSickNotes(tx: Client, memberId: string) {
  return tx.document.findMany({
    where: { ownerMemberId: memberId, type: "SICK_NOTE" },
    select: { id: true, storageBucket: true, storageKey: true, deletedAt: true },
  });
}

async function countUnsent(tx: Client, documentIds: string[]) {
  if (documentIds.length === 0) return 0;
  const sent = await tx.sickNoteExport.findMany({
    where: { status: "SENT", documentIds: { hasSome: documentIds } },
    select: { documentIds: true },
  });
  const sentIds = new Set(sent.flatMap((row) => row.documentIds));
  return documentIds.filter((id) => !sentIds.has(id)).length;
}

/** The person's current and earlier names and addresses, so an old one does not survive in a log. */
async function collectIdentities(tx: Client, member: AnonymizableMember) {
  const [invitations, renames, authUser] = await Promise.all([
    tx.invitation.findMany({
      where: { memberId: member.id },
      select: { email: true, firstName: true, lastName: true },
    }),
    tx.auditLog.findMany({
      where: { targetType: "member", targetId: member.id, action: "member.updated" },
      select: { before: true },
    }),
    member.authUserId
      ? tx.user.findUnique({
          where: { id: member.authUserId },
          select: { email: true, name: true },
        })
      : null,
  ]);
  const former = renames.map(({ before }) => (before ?? {}) as Record<string, unknown>);
  const names = [member, ...invitations, ...former].flatMap((source) => namesOf(source, member));
  names.push(text(authUser?.name));

  return {
    emails: distinct([member.email, text(authUser?.email), ...invitations.map((i) => i.email)]),
    names: distinct(names),
  };
}

type NameFields = { firstName?: unknown; lastName?: unknown; displayName?: unknown };

/** The names a record gives a member, in both orders. A rename logs only the part that changed. */
function namesOf(source: NameFields, member: { firstName: string; lastName: string }) {
  const first = text(source.firstName) || member.firstName;
  const last = text(source.lastName) || member.lastName;
  return [`${first} ${last}`, `${last} ${first}`, text(source.displayName)];
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

/**
 * Colleagues who have, or once had, one of the same names: their own records have to keep it, and
 * an old record holds the name of its time.
 */
async function findNamesakes(tx: Client, memberId: string, names: readonly string[]) {
  const [others, renames] = await Promise.all([
    tx.member.findMany({
      where: { id: { not: memberId }, anonymizedAt: null },
      select: { id: true, firstName: true, lastName: true, displayName: true },
    }),
    tx.auditLog.findMany({
      where: { targetType: "member", targetId: { not: memberId }, action: "member.updated" },
      select: { targetId: true, before: true },
    }),
  ]);
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return new Map(
    others.flatMap((other) => {
      const former = renames
        .filter(({ targetId }) => targetId === other.id)
        .map(({ before }) => (before ?? {}) as NameFields);
      const shared = distinct(
        [other, ...former].flatMap((source) => namesOf(source, other)),
      ).filter((name) => wanted.has(name.toLowerCase()));
      return shared.length > 0 ? [[other.id, shared] as const] : [];
    }),
  );
}

/** Longest first, so a longer name is replaced before a shorter one inside it. */
function distinct(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
}

async function deleteAccessData(tx: Client, member: AnonymizableMember, target: ScrubTarget) {
  await tx.apiToken.deleteMany({ where: { memberId: member.id } });
  await tx.passwordSignInLockout.deleteMany({ where: { memberId: member.id } });
  await tx.verification.deleteMany({
    where: {
      OR: [
        // The magic link keeps the address in a JSON value, a password reset the user id.
        ...target.emails.map((email) => ({
          value: { contains: `"${email}"`, mode: "insensitive" as const },
        })),
        ...(member.authUserId ? [{ value: member.authUserId }] : []),
      ],
    },
  });
  // Takes the sessions, passwords, passkeys, authenticators and app grants with it.
  if (member.authUserId) await tx.user.delete({ where: { id: member.authUserId } });
}

async function deletePersonalRecords(tx: Client, memberId: string, target: ScrubTarget) {
  const { pseudonym } = target;
  await tx.invitation.updateMany({
    where: { OR: [{ memberId }, { email: { in: [...target.emails] } }] },
    data: {
      email: pseudonym.email,
      firstName: pseudonym.firstName,
      lastName: pseudonym.lastName,
    },
  });
  await tx.notification.deleteMany({ where: { memberId } });
  await tx.notificationDelivery.deleteMany({
    where: { OR: [{ memberId }, { email: { in: [...target.emails] } }] },
  });
  await tx.notificationPreference.deleteMany({ where: { memberId } });
  await tx.timeEntryDraft.deleteMany({ where: { memberId } });
  await tx.runningTimer.deleteMany({ where: { memberId } });
  await anonymizeContracts(tx, memberId);

  await tx.memberProfilePeriod.updateMany({ where: { memberId }, data: { reason: null } });
  await tx.leaveAllowance.updateMany({ where: { memberId }, data: { note: null } });
  const leaves = await tx.leave.findMany({ where: { memberId }, select: { id: true } });
  await tx.leave.updateMany({
    where: { memberId },
    data: { note: null, attachmentDocumentId: null },
  });
  await tx.leaveExternalSync.updateMany({
    where: { leaveId: { in: leaves.map(({ id }) => id) } },
    // A refused sync names the address it was for.
    data: { lastError: null },
  });
  await tx.leaveExternalSync.updateMany({
    // The calendar's owner is the person's own address; a Slack target is a channel.
    where: { leaveId: { in: leaves.map(({ id }) => id) }, channel: "GOOGLE_CALENDAR" },
    data: { externalTarget: null },
  });

  await tx.document.deleteMany({ where: { ownerMemberId: memberId, type: "SICK_NOTE" } });
  // The words the search knows of the kept files. The indexer skips the files from now on.
  await tx.documentText.deleteMany({ where: { document: { ownerMemberId: memberId } } });
  // The kept payslips and invoices are often named after the person.
  await tx.$executeRaw`
    UPDATE documents
    SET original_filename = 'anonymous-' || type::text ||
      coalesce(lower(substring(original_filename from '[.][A-Za-z0-9]{1,5}$')), '')
    WHERE owner_member_id = ${memberId}::uuid`;
}

/** Replaces the person in frozen reports, attendance snapshots, notifications and the audit log. */
async function scrubStoredJson(tx: Client, target: ScrubTarget) {
  let changed = 0;

  const exports = await tx.$queryRaw<{ id: string; title: string; value: Prisma.JsonValue }[]>`
    SELECT id, title, render_snapshot AS value FROM report_exports
    WHERE ${mentions(Prisma.sql`title || ' ' || render_snapshot::text`, target)}`;
  for (const row of exports) {
    await tx.reportExport.update({
      where: { id: row.id },
      data: { title: scrubText(row.title, target), renderSnapshot: asJson(row.value, target) },
    });
    changed += 1;
  }

  const months = await tx.$queryRaw<{ year: number; month: number; value: Prisma.JsonValue }[]>`
    SELECT year, month, payload AS value FROM attendance_month_snapshots
    WHERE ${mentions(Prisma.sql`payload::text`, target)}`;
  for (const { year, month, value } of months) {
    // The hash covers the days, not the names, so the month stays acknowledged.
    await tx.attendanceMonthSnapshot.update({
      where: { year_month: { year, month } },
      data: { payload: asJson(value, target) },
    });
    changed += 1;
  }

  const notifications = await tx.$queryRaw<{ id: string; value: Prisma.JsonValue }[]>`
    SELECT id, metadata AS value FROM notifications
    WHERE ${mentions(Prisma.sql`metadata::text`, target)}`;
  for (const { id, value } of notifications) {
    await tx.notification.update({ where: { id }, data: { metadata: asJson(value, target) } });
    changed += 1;
  }

  const deliveries = await tx.$queryRaw<{ id: string; value: Prisma.JsonValue }[]>`
    SELECT id, metadata AS value FROM notification_deliveries
    WHERE ${mentions(Prisma.sql`metadata::text`, target)}`;
  for (const { id, value } of deliveries) {
    await tx.notificationDelivery.update({
      where: { id },
      data: { metadata: asJson(value, target) },
    });
    changed += 1;
  }

  return changed + (await scrubAuditLog(tx, target));
}

async function scrubAuditLog(tx: Client, target: ScrubTarget) {
  const { memberId } = target;
  await tx.auditLog.updateMany({
    where: { actorMemberId: memberId },
    data: { ipAddress: null, userAgent: null },
  });

  type Row = {
    id: string;
    action: string;
    targetId: string;
    owned: boolean;
    before: Prisma.JsonValue;
    after: Prisma.JsonValue;
  };
  // What is about the person: the member itself, and their leave, payslips and invoices.
  const rows = await tx.$queryRaw<Row[]>`
    WITH owned AS (
      SELECT ${memberId}::text AS id
      UNION SELECT id::text FROM leaves WHERE member_id = ${memberId}::uuid
      UNION SELECT id::text FROM payslips WHERE employee_member_id = ${memberId}::uuid
      UNION SELECT invoice.id::text FROM contractor_invoices invoice
        JOIN timesheets ON timesheets.id = invoice.timesheet_id
        WHERE timesheets.contractor_member_id = ${memberId}::uuid
      UNION SELECT id::text FROM documents WHERE owner_member_id = ${memberId}::uuid
      UNION SELECT id::text FROM contract_documents WHERE member_id = ${memberId}::uuid
    )
    SELECT id, action, target_id AS "targetId", before, after, target_id IN (SELECT id FROM owned) AS owned
    FROM audit_logs
    WHERE target_id IN (SELECT id FROM owned)
      OR ${mentions(Prisma.sql`coalesce(before::text, '') || ' ' || coalesce(after::text, '')`, target)}`;

  let changed = 0;
  for (const row of rows) {
    const clean = (value: Prisma.JsonValue) =>
      scrubJson(
        row.owned ? dropPersonalFields(value, row.action, target) : value,
        target,
        row.targetId,
      );
    const before = clean(row.before);
    const after = clean(row.after);
    if (before === row.before && after === row.after) continue;
    await tx.auditLog.update({
      where: { id: row.id },
      data: {
        ...(before === row.before ? {} : { before: before as Prisma.InputJsonValue }),
        ...(after === row.after ? {} : { after: after as Prisma.InputJsonValue }),
      },
    });
    changed += 1;
  }
  return changed;
}

/** The top-level fields of an audit payload that describe the person rather than the change. */
function dropPersonalFields(value: Prisma.JsonValue, action: string, target: ScrubTarget) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  let next: Prisma.JsonObject = value;
  const set = (key: string, replacement: string | null) => {
    if (typeof value[key] === "string") next = { ...next, [key]: replacement };
  };
  for (const key of ["firstName", "lastName", "displayName", "email"] as const) {
    set(key, target.pseudonym[key]);
  }
  for (const key of ["note", "originalFilename", "filename"]) set(key, null);
  // Elsewhere `reason` is a code; on a profile change it is what an admin wrote.
  if (action.startsWith("member.profile")) set("reason", null);
  return next;
}

function asJson(value: Prisma.JsonValue, target: ScrubTarget) {
  return scrubJson(value, target) as Prisma.InputJsonValue;
}

/** True where the text holds the member's id, one of their names or one of their addresses. */
function mentions(column: Prisma.Sql, target: ScrubTarget) {
  const needles = [target.memberId, ...target.emails, ...target.names].map((needle) =>
    // As it stands inside JSON, where a quote or a backslash is escaped.
    JSON.stringify(needle).slice(1, -1).toLowerCase(),
  );
  return Prisma.sql`(${Prisma.join(
    needles.map((needle) => Prisma.sql`position(${needle} in lower(${column})) > 0`),
    " OR ",
  )})`;
}
