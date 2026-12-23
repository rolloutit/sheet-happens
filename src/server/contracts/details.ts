import { isDateValue } from "@/src/lib/date-values";
import {
  missingOrderFields,
  ORDER_FIELD_KEYS,
  ORDER_FIELD_MAX_LINES,
  orderField,
  orderFieldGroup,
  orderFieldLimit,
  splitLines,
  type OrderDetails,
  type OrderFieldGroup,
  type OrderFieldKey,
} from "@/src/lib/contracts";

import {
  audit,
  fromIsoDay,
  inTransaction,
  toIsoDay,
  type ActorContext,
  type ContractDeps,
  type ContractTx,
} from "./db";
import { ContractError } from "./errors";
import { DEFAULT_PROJECT_TERMS } from "./order-content";

/** Whose details: the company is one record, the other two are found through the assignment. */
export type DetailsScope = { memberId: string; projectId: string };

export type OrderDetailsForm = {
  details: OrderDetails;
  /** What the form asks for: only the fields nobody has filled in. */
  missing: OrderFieldKey[];
  /** What the app already knows about a missing field. Offered in the form, never saved unseen. */
  suggestions: Partial<Record<OrderFieldKey, string>>;
};

/** Deliberately loose, like the other addresses in the app: the mail server is the real check. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function loadOrderDetails(
  tx: ContractTx,
  { memberId, projectId }: DetailsScope,
): Promise<OrderDetails> {
  const [company, contractor, project] = await Promise.all([
    tx.companyProfile.findUnique({ where: { id: "system" } }),
    tx.contractorProfile.findUnique({ where: { memberId } }),
    tx.projectOrderTerms.findUnique({ where: { projectId } }),
  ]);
  const records: Record<OrderFieldGroup, Record<string, unknown> | null> = {
    company,
    contractor,
    project,
  };

  return Object.fromEntries(
    ORDER_FIELD_KEYS.map((key) => {
      const value = records[orderFieldGroup(key)]?.[columnOf(key)] ?? null;
      return [key, toFieldValue(value)];
    }),
  ) as OrderDetails;
}

export async function getOrderDetailsForm(
  tx: ContractTx,
  scope: DetailsScope,
): Promise<OrderDetailsForm> {
  const [details, member, project, payroll] = await Promise.all([
    loadOrderDetails(tx, scope),
    tx.member.findUniqueOrThrow({
      where: { id: scope.memberId },
      select: { displayName: true, email: true, locale: true },
    }),
    tx.project.findUniqueOrThrow({ where: { id: scope.projectId }, select: { name: true } }),
    // Only a saved name: the built-in default of the payroll settings is not this company's.
    tx.payrollSettings.findUnique({ where: { id: "system" }, select: { employerName: true } }),
  ]);
  const known: Partial<Record<OrderFieldKey, string>> = {
    ...DEFAULT_PROJECT_TERMS,
    ...(payroll ? { "company.legalName": payroll.employerName } : {}),
    "contractor.contactName": member.displayName,
    "contractor.contactEmail": member.email,
    "contractor.preferredLanguage": member.locale.startsWith("en") ? "en" : "hu",
    "project.nameHu": project.name,
    "project.nameEn": project.name,
  };
  const missing = missingOrderFields(details);

  return {
    details,
    missing,
    suggestions: Object.fromEntries(
      missing.flatMap((key) => (known[key] ? [[key, known[key]]] : [])),
    ),
  };
}

/**
 * Saves the fields it is given and leaves the rest alone. A required field left blank stays
 * unanswered and is asked for again; an optional one is remembered as blank on purpose.
 */
export async function saveOrderDetails(
  input: DetailsScope & { fields: Partial<Record<OrderFieldKey, string>> },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  const values = Object.entries(input.fields).map(
    ([key, value]) =>
      [key as OrderFieldKey, normalizeField(key as OrderFieldKey, value ?? "")] as const,
  );

  await inTransaction(deps, async (tx) => {
    const before = await loadOrderDetails(tx, input);
    const changed = values.filter(([key, value]) => before[key] !== value);
    const dataOf = (group: OrderFieldGroup) =>
      Object.fromEntries(
        changed
          .filter(([key]) => orderFieldGroup(key) === group)
          .map(([key, value]) => [columnOf(key), toColumnValue(key, value)]),
      );
    const updatedByMemberId = actor.actorMemberId;
    const { memberId, projectId } = input;

    const company = dataOf("company");
    if (Object.keys(company).length > 0) {
      const data = { ...company, updatedByMemberId };
      await tx.companyProfile.upsert({
        where: { id: "system" },
        create: { id: "system", ...data },
        update: data,
      });
      await auditFields("company_profile", "system", company);
    }
    const contractor = dataOf("contractor");
    if (Object.keys(contractor).length > 0) {
      const data = { ...contractor, updatedByMemberId };
      await tx.contractorProfile.upsert({
        where: { memberId },
        create: { memberId, ...data },
        update: data,
      });
      await auditFields("contractor_profile", memberId, contractor);
    }
    const project = dataOf("project");
    if (Object.keys(project).length > 0) {
      const data = { ...project, updatedByMemberId };
      await tx.projectOrderTerms.upsert({
        where: { projectId },
        create: { projectId, ...data },
        update: data,
      });
      await auditFields("project_order_terms", projectId, project);
    }

    /** Which fields changed, never to what: these are tax numbers and addresses. */
    function auditFields(targetType: string, targetId: string, data: Record<string, unknown>) {
      return audit(tx, actor, {
        action: `${targetType}.updated`,
        targetType,
        targetId,
        after: { fields: Object.keys(data) },
      });
    }
  });
}

function normalizeField(key: OrderFieldKey, raw: string): string | null {
  const { kind, required } = orderField(key);
  const value = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n]+/gu, " ")
    .trim();
  if (!value) return required ? null : "";
  if (value.length > orderFieldLimit(key) || splitLines(value).length > ORDER_FIELD_MAX_LINES) {
    throw new ContractError("invalid_field");
  }
  if (kind === "email" && !EMAIL_PATTERN.test(value)) throw new ContractError("invalid_field");
  if (kind === "date" && !isDateValue(value)) throw new ContractError("invalid_field");
  if (kind === "yesNo" && value !== "yes" && value !== "no") {
    throw new ContractError("invalid_field");
  }
  if (kind === "language" && value !== "hu" && value !== "en") {
    throw new ContractError("invalid_field");
  }
  return kind === "text" ? value.replace(/\s+/g, " ") : value;
}

function columnOf(key: OrderFieldKey) {
  return key.slice(key.indexOf(".") + 1);
}

function toFieldValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value instanceof Date) return toIsoDay(value);
  return String(value);
}

function toColumnValue(key: OrderFieldKey, value: string | null) {
  const { kind } = orderField(key);
  if (value === null) return null;
  if (kind === "yesNo") return value === "yes";
  if (kind === "date") return fromIsoDay(value);
  return value;
}
