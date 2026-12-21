import {
  ATTENDANCE_TEMPLATE_TOKENS,
  unknownTemplateTokens,
  type AttendanceTemplateLanguage,
} from "@/src/lib/attendance-templates";
import {
  SICK_NOTE_TEMPLATE_TOKENS,
  type SickNoteAttachmentMode,
} from "@/src/lib/sick-note-templates";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

/**
 * Who receives the attendance record and how it reads: one system-wide row (`payroll_settings`,
 * id `system`), edited by admins on /settings. A missing row behaves as the defaults below, so a
 * fresh install can preview and download before anyone has saved the section.
 */

export type PayrollSettingsValue = {
  employerName: string;
  workplace: string;
  accountantEmails: string[];
  ccEmails: string[];
  language: AttendanceTemplateLanguage;
  subjectTemplate: string;
  bodyTemplate: string;
  /** The sick note email: same recipients, its own words and attachment style. */
  sickNoteSubjectTemplate: string;
  sickNoteBodyTemplate: string;
  sickNoteAttachmentMode: SickNoteAttachmentMode;
};

export const payrollSettingsDefaults: PayrollSettingsValue = {
  employerName: "Runios IT Kft.",
  workplace: "Remote / Székesfehérvár",
  // A placeholder on purpose: sending is refused until a real address replaces it.
  accountantEmails: ["accountant@example.com"],
  ccEmails: ["office@rolloutit.net"],
  language: "hu",
  subjectTemplate: "Munkaidőnapló {year} {months}",
  bodyTemplate: "Sziasztok!\n\nKüldöm a munkaidő nyilvántartást.\n\nÜdv,\nRollout Office",
  // Mirrored by the column defaults of the migration that added them.
  sickNoteSubjectTemplate: "Orvosi igazolások {year} {months}",
  sickNoteBodyTemplate:
    "Sziasztok!\n\nCsatolom a(z) {year} {months} havi orvosi igazolásokat ({count} db):\n{list}\n\nÜdv,\nRollout Office",
  // Separate files open with one click in any mail client; a zip is there for long months.
  sickNoteAttachmentMode: "files",
};

export const PAYROLL_LIMITS = {
  name: 200,
  emails: 10,
  subject: 200,
  body: 5000,
} as const;

/** Deliberately loose, like the support address: the mail server is the real check. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type PayrollSettingsField = keyof PayrollSettingsValue;

export type PayrollSettingsErrorCode =
  | "REQUIRED"
  | "TOO_LONG"
  | "INVALID_EMAIL"
  | "TOO_MANY_EMAILS"
  | "UNKNOWN_TOKEN"
  | "INVALID_LANGUAGE"
  | "INVALID_ATTACHMENT_MODE";

export class PayrollSettingsError extends Error {
  constructor(
    readonly field: PayrollSettingsField,
    readonly code: PayrollSettingsErrorCode,
    readonly detail?: string,
  ) {
    super(`${field}: ${code}${detail ? ` (${detail})` : ""}`);
    this.name = "PayrollSettingsError";
  }
}

/** Addresses that only ever stand in for a real one; mail to them is never sent. */
export function isPlaceholderEmail(email: string) {
  const domain = email.split("@").pop()?.toLowerCase() ?? "";
  return domain === "example.com" || domain.endsWith(".example.com");
}

/** Splits a list typed as one field (commas, semicolons, spaces, lines), lower-cased, unique. */
export function parseEmailList(raw: string) {
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export async function getPayrollSettings(
  client: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<PayrollSettingsValue> {
  const row = await client.payrollSettings.findUnique({ where: { id: "system" } });
  if (!row) return { ...payrollSettingsDefaults };

  return {
    employerName: row.employerName,
    workplace: row.workplace,
    accountantEmails: row.accountantEmails,
    ccEmails: row.ccEmails,
    language: row.language === "en" ? "en" : "hu",
    subjectTemplate: row.subjectTemplate,
    bodyTemplate: row.bodyTemplate,
    sickNoteSubjectTemplate: row.sickNoteSubjectTemplate,
    sickNoteBodyTemplate: row.sickNoteBodyTemplate,
    sickNoteAttachmentMode: row.sickNoteAttachmentMode === "zip" ? "zip" : "files",
  };
}

/** Trims, lower-cases and checks a value; throws the first problem found. */
export function normalizePayrollSettings(value: PayrollSettingsValue): PayrollSettingsValue {
  const text = (field: "employerName" | "workplace") => {
    const trimmed = value[field].trim();
    if (!trimmed) throw new PayrollSettingsError(field, "REQUIRED");
    if (trimmed.length > PAYROLL_LIMITS.name) throw new PayrollSettingsError(field, "TOO_LONG");
    return trimmed;
  };
  const emails = (field: "accountantEmails" | "ccEmails", required: boolean) => {
    const list = [...new Set(value[field].map((email) => email.trim().toLowerCase()))].filter(
      Boolean,
    );
    if (required && list.length === 0) throw new PayrollSettingsError(field, "REQUIRED");
    if (list.length > PAYROLL_LIMITS.emails) {
      throw new PayrollSettingsError(field, "TOO_MANY_EMAILS");
    }
    const invalid = list.find((email) => email.length > 254 || !EMAIL_PATTERN.test(email));
    if (invalid) throw new PayrollSettingsError(field, "INVALID_EMAIL", invalid);
    return list;
  };
  const template = (
    field: "subjectTemplate" | "bodyTemplate" | "sickNoteSubjectTemplate" | "sickNoteBodyTemplate",
    limit: number,
    tokens: readonly string[] = ATTENDANCE_TEMPLATE_TOKENS,
  ) => {
    const trimmed = value[field].replace(/\r\n?/g, "\n").trim();
    if (!trimmed) throw new PayrollSettingsError(field, "REQUIRED");
    if (trimmed.length > limit) throw new PayrollSettingsError(field, "TOO_LONG");
    const unknown = unknownTemplateTokens(trimmed, tokens);
    if (unknown.length > 0) {
      throw new PayrollSettingsError(field, "UNKNOWN_TOKEN", `{${unknown[0]}}`);
    }
    return trimmed;
  };
  if (value.language !== "hu" && value.language !== "en") {
    throw new PayrollSettingsError("language", "INVALID_LANGUAGE");
  }
  if (value.sickNoteAttachmentMode !== "files" && value.sickNoteAttachmentMode !== "zip") {
    throw new PayrollSettingsError("sickNoteAttachmentMode", "INVALID_ATTACHMENT_MODE");
  }

  return {
    employerName: text("employerName"),
    workplace: text("workplace"),
    accountantEmails: emails("accountantEmails", true),
    ccEmails: emails("ccEmails", false),
    language: value.language,
    subjectTemplate: template("subjectTemplate", PAYROLL_LIMITS.subject),
    bodyTemplate: template("bodyTemplate", PAYROLL_LIMITS.body),
    sickNoteSubjectTemplate: template(
      "sickNoteSubjectTemplate",
      PAYROLL_LIMITS.subject,
      SICK_NOTE_TEMPLATE_TOKENS,
    ),
    sickNoteBodyTemplate: template(
      "sickNoteBodyTemplate",
      PAYROLL_LIMITS.body,
      SICK_NOTE_TEMPLATE_TOKENS,
    ),
    sickNoteAttachmentMode: value.sickNoteAttachmentMode,
  };
}

export async function updatePayrollSettings(input: {
  actorMemberId: string;
  value: PayrollSettingsValue;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
}) {
  const next = normalizePayrollSettings(input.value);

  await prisma.$transaction(async (tx) => {
    const before = await getPayrollSettings(tx);
    await tx.payrollSettings.upsert({
      where: { id: "system" },
      create: { id: "system", ...next, updatedByMemberId: input.actorMemberId },
      update: { ...next, updatedByMemberId: input.actorMemberId },
    });

    const changed = (Object.keys(next) as PayrollSettingsField[]).filter(
      (field) => JSON.stringify(before[field]) !== JSON.stringify(next[field]),
    );
    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "payroll_settings.updated",
        targetType: "payroll_settings",
        targetId: "system",
        before: pick(before, changed),
        after: pick(next, changed),
        ...input.requestMetadata,
      },
    });
  });

  return next;
}

function pick(value: PayrollSettingsValue, fields: PayrollSettingsField[]) {
  return Object.fromEntries(fields.map((field) => [field, value[field]]));
}
