import {
  CONTRACT_FIELD_GROUPS,
  contractField,
  contractFieldGroup,
  contractFieldKeys,
  INVOICE_COMPANY_KEYS,
  type ContractDetails,
  type ContractFieldGroup,
  type ContractFieldKey,
  type ContractKind,
} from "@/src/lib/contracts";
import { getPairedBusiness } from "@/src/server/quick/partners";

import { loadCompanySuggestions } from "./company";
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
import { normalizeField } from "./normalize";
import { DEFAULT_PROJECT_TERMS } from "./order-content";
import { PAYSLIP_FIELDS, suggestFromPayslip } from "./payslip-details";

/** Whose details: the company is one record, the others belong to the person or the project. */
export type DetailsScope =
  | { kind: "order"; memberId: string; projectId: string }
  | { kind: Exclude<ContractKind, "order">; memberId: string };

export type ContractDetailsInput = Partial<Record<ContractFieldKey, string>>;

export type ContractDetailsForm = {
  /** Every field this kind of document uses, in the order the form shows them. */
  fields: ContractFieldKey[];
  details: ContractDetails;
  /** What the form asks for: only the fields nobody has filled in. */
  missing: ContractFieldKey[];
  /** What the app already knows about a missing field. Offered in the form, saved with it. */
  suggestions: ContractDetailsInput;
  /** `YYYY-MM-DD`: the month of the payslip some of the suggestions were read from. */
  payslipMonth?: string | null;
  /** The partner in QUiCK some of the suggestions about the contractor are from. */
  quickPartner: string | null;
};

/** What QUiCK knows about a business, too. */
const BUSINESS_KEYS = [
  "contractor.businessName",
  "contractor.seat",
  "contractor.taxNumber",
] as const satisfies readonly ContractFieldKey[];

/** What a contractor may enter themselves, and an invoice has to show. */
const INVOICE_COLUMNS = ["businessName", "seat", "taxNumber"];

export async function loadDetails(tx: ContractTx, scope: DetailsScope): Promise<ContractDetails> {
  const { memberId } = scope;
  const records: Partial<Record<ContractFieldGroup, Record<string, unknown> | null>> = {
    company: await tx.companyProfile.findUnique({ where: { id: "system" } }),
    ...(scope.kind === "order"
      ? {
          contractor: await tx.contractorProfile.findUnique({ where: { memberId } }),
          project: await tx.projectOrderTerms.findUnique({
            where: { projectId: scope.projectId },
          }),
        }
      : { employee: await tx.employeeLegalProfile.findUnique({ where: { memberId } }) }),
  };

  return Object.fromEntries(
    contractFieldKeys(scope.kind).map((key) => [
      key,
      toFieldValue(records[contractFieldGroup(key)]?.[columnOf(key)] ?? null),
    ]),
  );
}

export async function getDetailsForm(
  tx: ContractTx,
  scope: DetailsScope,
  deps: ContractDeps = {},
): Promise<ContractDetailsForm> {
  const fields = [...contractFieldKeys(scope.kind)];
  const details = await loadDetails(tx, scope);
  const missing = fields.filter((key) => (details[key] ?? null) === null);
  const payslip =
    scope.kind !== "order" && missing.some((key) => PAYSLIP_FIELDS.includes(key))
      ? await suggestFromPayslip(tx, scope.memberId, deps)
      : null;
  // A payslip spells a name the way the authorities know it; the app only how people use it.
  const known: ContractDetailsInput =
    missing.length > 0 ? { ...(await loadSuggestions(tx, scope)), ...payslip?.fields } : {};
  // Asked only when it can answer something: QUiCK takes seconds.
  const business =
    scope.kind === "order" && BUSINESS_KEYS.some((key) => missing.includes(key))
      ? await getPairedBusiness(scope.memberId, { ...deps.quick, db: tx })
      : null;
  if (business) {
    known["contractor.businessName"] = business.name;
    known["contractor.seat"] = business.address ?? undefined;
    known["contractor.taxNumber"] = business.taxNumber ?? undefined;
  }

  return {
    fields,
    details,
    missing,
    suggestions: Object.fromEntries(
      missing.flatMap((key) => (known[key] ? [[key, known[key]]] : [])),
    ),
    payslipMonth: missing.some((key) => payslip?.fields[key]) ? payslip!.month : null,
    quickPartner:
      business && BUSINESS_KEYS.some((key) => missing.includes(key) && known[key])
        ? business.name
        : null,
  };
}

async function loadSuggestions(tx: ContractTx, scope: DetailsScope): Promise<ContractDetailsInput> {
  const company = await loadCompanySuggestions(tx);
  const member = await tx.member.findUniqueOrThrow({
    where: { id: scope.memberId },
    select: {
      displayName: true,
      firstName: true,
      lastName: true,
      email: true,
      locale: true,
      employmentSchedules: { orderBy: { validFrom: "asc" }, take: 1, select: { validFrom: true } },
    },
  });

  if (scope.kind !== "order") {
    const [first] = member.employmentSchedules;
    return {
      ...company,
      // The paper is Hungarian, so the family name comes first, whatever the app shows.
      "employee.legalName": `${member.lastName} ${member.firstName}`.trim(),
      ...(first
        ? {
            "employee.contractDate": toIsoDay(first.validFrom),
            "employee.employmentStart": toIsoDay(first.validFrom),
          }
        : {}),
    };
  }
  const { name } = await tx.project.findUniqueOrThrow({
    where: { id: scope.projectId },
    select: { name: true },
  });
  return {
    ...DEFAULT_PROJECT_TERMS,
    ...company,
    "contractor.contactName": member.displayName,
    "contractor.contactEmail": member.email,
    "contractor.preferredLanguage": member.locale.startsWith("en") ? "en" : "hu",
    "project.nameHu": name,
    "project.nameEn": name,
  };
}

/**
 * Saves the fields it is given and leaves the rest alone. A required field left blank stays
 * unanswered and is asked for again; an optional one is remembered as blank on purpose.
 */
export async function saveDetails(
  scope: DetailsScope,
  fields: ContractDetailsInput,
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  const own = contractFieldKeys(scope.kind);
  const values = (Object.entries(fields) as [ContractFieldKey, string | undefined][]).map(
    ([key, value]) => {
      if (!own.includes(key)) throw new ContractError("invalid_field");
      return [key, normalizeField(key, value ?? "")] as const;
    },
  );

  await inTransaction(deps, async (tx) => {
    const before = await loadDetails(tx, scope);
    const changed = values.filter(([key, value]) => before[key] !== value);
    // As on the settings page: contractors' invoices are compared with these.
    if (changed.some(([key, value]) => value === null && isNeededOnInvoices(key))) {
      throw new ContractError("invalid_field");
    }

    for (const group of CONTRACT_FIELD_GROUPS) {
      const data = Object.fromEntries(
        changed
          .filter(([key]) => contractFieldGroup(key) === group)
          .map(([key, value]) => [columnOf(key), toColumnValue(key, value)]),
      );
      if (Object.keys(data).length === 0) continue;
      const target = await writeGroup(tx, group, scope, {
        ...data,
        updatedByMemberId: actor.actorMemberId,
      });
      // Which fields changed, never to what: these are tax numbers, addresses and identifiers.
      await audit(tx, actor, {
        action: `${target.type}.updated`,
        targetType: target.type,
        targetId: target.id,
        after: { fields: Object.keys(data) },
      });
    }
  });
}

async function writeGroup(
  tx: ContractTx,
  group: ContractFieldGroup,
  scope: DetailsScope,
  data: Record<string, unknown>,
): Promise<{ type: string; id: string }> {
  const { memberId } = scope;
  if (group === "company") {
    const id = "system";
    await tx.companyProfile.upsert({ where: { id }, create: { id, ...data }, update: data });
    return { type: "company_profile", id };
  }
  if (group === "contractor") {
    // Who wrote last says whether an admin has seen what the contractor entered about their business
    // (`getInvoiceParties`), so an admin's change to another field must not look like that.
    const unseen =
      !INVOICE_COLUMNS.some((column) => column in data) &&
      (await tx.contractorProfile.count({ where: { memberId, updatedByMemberId: memberId } })) > 0;
    await tx.contractorProfile.upsert({
      where: { memberId },
      create: { memberId, ...data },
      update: unseen ? { ...data, updatedByMemberId: memberId } : data,
    });
    return { type: "contractor_profile", id: memberId };
  }
  if (group === "employee") {
    await tx.employeeLegalProfile.upsert({
      where: { memberId },
      create: { memberId, ...data },
      update: data,
    });
    return { type: "employee_legal_profile", id: memberId };
  }
  // Only an order has fields of a project.
  if (scope.kind !== "order") throw new ContractError("invalid_field");
  const { projectId } = scope;
  await tx.projectOrderTerms.upsert({
    where: { projectId },
    create: { projectId, ...data },
    update: data,
  });
  return { type: "project_order_terms", id: projectId };
}

function isNeededOnInvoices(key: ContractFieldKey) {
  return INVOICE_COMPANY_KEYS.some((needed) => needed === key);
}

function columnOf(key: ContractFieldKey) {
  return key.slice(key.indexOf(".") + 1);
}

function toFieldValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value instanceof Date) return toIsoDay(value);
  return String(value);
}

function toColumnValue(key: ContractFieldKey, value: string | null) {
  const { kind } = contractField(key);
  if (value === null) return null;
  if (kind === "yesNo") return value === "yes";
  if (kind === "date") return fromIsoDay(value);
  return value;
}
