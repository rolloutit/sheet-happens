import {
  COMPANY_FIELD_KEYS,
  INVOICE_COMPANY_KEYS,
  type CompanyFieldKey,
} from "@/src/lib/contracts";
import { prisma } from "@/src/server/db/client";

import { audit, inTransaction, type ActorContext, type ContractDeps, type ContractTx } from "./db";
import { ContractError } from "./errors";
import { normalizeField } from "./normalize";

/** Our own company: one record, edited on /settings and printed on every order and amendment. */

export type CompanyDetails = Record<CompanyFieldKey, string | null>;

/** Offered until an admin saves something else. */
const DEFAULT_COMPANY_DETAILS = {
  "company.contactEmail": "office@rolloutit.net",
  "company.signingPlace": "Székesfehérvár",
} as const satisfies Partial<Record<CompanyFieldKey, string>>;

export async function loadCompanySuggestions(
  db: Pick<ContractTx, "payrollSettings">,
): Promise<Partial<Record<CompanyFieldKey, string>>> {
  // Only a saved name: the built-in default of the payroll settings is not this company's.
  const payroll = await db.payrollSettings.findUnique({
    where: { id: "system" },
    select: { employerName: true },
  });
  return {
    ...DEFAULT_COMPANY_DETAILS,
    ...(payroll ? { "company.legalName": payroll.employerName } : {}),
  };
}

/** What is saved, and what the app would offer for the rest. */
export async function getCompanyDetails(
  db: Pick<ContractTx, "companyProfile" | "payrollSettings"> = prisma,
): Promise<CompanyDetails> {
  const [saved, suggestions] = await Promise.all([
    db.companyProfile.findUnique({ where: { id: "system" } }),
    loadCompanySuggestions(db),
  ]);
  return Object.fromEntries(
    COMPANY_FIELD_KEYS.map((key) => [key, saved?.[columnOf(key)] ?? suggestions[key] ?? null]),
  ) as CompanyDetails;
}

/** Saves the fields it is given. The three an invoice needs have to be there. */
export async function saveCompanyDetails(
  values: Partial<Record<CompanyFieldKey, string>>,
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  const next = Object.fromEntries(
    COMPANY_FIELD_KEYS.flatMap((key) => {
      const isRequired = INVOICE_COMPANY_KEYS.includes(key);
      const raw = values[key];
      if (raw === undefined && !isRequired) return [];
      const value = normalizeField(key, raw ?? "");
      if (isRequired && !value) throw new ContractError("invalid_field");
      if (key === "company.taxNumber" && !isPlausibleTaxNumber(value!)) {
        throw new ContractError("invalid_field");
      }
      return [[columnOf(key), value]];
    }),
  ) as Partial<Record<CompanyColumn, string | null>>;

  await inTransaction(deps, async (tx) => {
    const id = "system";
    const before = await tx.companyProfile.findUnique({ where: { id } });
    const fields = (Object.keys(next) as CompanyColumn[]).filter(
      (field) => (before?.[field] ?? null) !== next[field],
    );
    if (fields.length === 0) return;

    const data = { ...next, updatedByMemberId: actor.actorMemberId };
    await tx.companyProfile.upsert({ where: { id }, create: { id, ...data }, update: data });
    await audit(tx, actor, {
      action: "company_profile.updated",
      targetType: "company_profile",
      targetId: id,
      after: { fields },
    });
  });
}

/** Tax numbers differ by country, but none is as short as a typo or a "none". */
export function isPlausibleTaxNumber(value: string) {
  return value.replace(/\D/g, "").length >= 5;
}

type CompanyColumn = CompanyFieldKey extends `company.${infer Column}` ? Column : never;
const columnOf = (key: CompanyFieldKey) => key.slice("company.".length) as CompanyColumn;
