import {
  INVOICE_DETAIL_FIELDS,
  type InvoiceDetailField,
  type InvoiceDetails,
} from "@/src/lib/invoice-details";
import type { ContractFieldKey } from "@/src/lib/contracts";
import { prisma } from "@/src/server/db/client";

import { audit, inTransaction, type ActorContext, type ContractDeps, type ContractTx } from "./db";
import { normalizeField } from "./details";
import { ContractError } from "./errors";

/**
 * The name, address and tax number an invoice has to show for its two parties. They are the same
 * details the orders use. This file is the only part of the contracts a contractor's own request
 * reaches: it tells them which of their three details are missing and takes those, nothing else.
 */

const COMPANY_KEYS = {
  name: "company.legalName",
  address: "company.seat",
  taxNumber: "company.taxNumber",
} as const satisfies Record<InvoiceDetailField, ContractFieldKey>;
const CONTRACTOR_KEYS = {
  name: "contractor.businessName",
  address: "contractor.seat",
  taxNumber: "contractor.taxNumber",
} as const satisfies Record<InvoiceDetailField, ContractFieldKey>;

type PartiesDb = Pick<ContractTx, "companyProfile" | "contractorProfile" | "payrollSettings">;

/** Who a contractor's invoice goes to and who issues it, as the orders know them. */
export async function getInvoiceParties(memberId: string, db: PartiesDb = prisma) {
  const [buyer, contractor] = await Promise.all([
    getCompanyInvoiceDetails(db),
    db.contractorProfile.findUnique({
      where: { memberId },
      select: { businessName: true, seat: true, taxNumber: true, updatedByMemberId: true },
    }),
  ]);

  return {
    buyer,
    seller: {
      name: contractor?.businessName ?? null,
      address: contractor?.seat ?? null,
      taxNumber: contractor?.taxNumber ?? null,
    },
    /** The contractor was the last to write their details: no admin has looked at them yet. */
    sellerIsUnconfirmed: contractor?.updatedByMemberId === memberId,
  };
}

/** Our own company. Until its name is saved here, the employer's of the attendance record counts. */
export async function getCompanyInvoiceDetails(
  db: Pick<PartiesDb, "companyProfile" | "payrollSettings"> = prisma,
): Promise<InvoiceDetails> {
  const [company, payroll] = await Promise.all([
    db.companyProfile.findUnique({
      where: { id: "system" },
      select: { legalName: true, seat: true, taxNumber: true },
    }),
    db.payrollSettings.findUnique({ where: { id: "system" }, select: { employerName: true } }),
  ]);

  return {
    name: company?.legalName ?? payroll?.employerName ?? null,
    address: company?.seat ?? null,
    taxNumber: company?.taxNumber ?? null,
  };
}

export async function saveCompanyInvoiceDetails(
  values: Record<InvoiceDetailField, string>,
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  const next = {
    legalName: requiredValue(COMPANY_KEYS, "name", values.name),
    seat: requiredValue(COMPANY_KEYS, "address", values.address),
    taxNumber: requiredValue(COMPANY_KEYS, "taxNumber", values.taxNumber),
  };

  await inTransaction(deps, async (tx) => {
    const id = "system";
    const before = await tx.companyProfile.findUnique({
      where: { id },
      select: { legalName: true, seat: true, taxNumber: true },
    });
    const fields = (Object.keys(next) as (keyof typeof next)[]).filter(
      (field) => before?.[field] !== next[field],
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

/** What a contractor still has to tell about their business before they can upload an invoice. */
export async function getMissingSellerDetails(
  memberId: string,
  db: Pick<PartiesDb, "contractorProfile"> = prisma,
): Promise<InvoiceDetailField[]> {
  const contractor = await db.contractorProfile.findUnique({
    where: { memberId },
    select: { businessName: true, seat: true, taxNumber: true },
  });
  const details: InvoiceDetails = {
    name: contractor?.businessName ?? null,
    address: contractor?.seat ?? null,
    taxNumber: contractor?.taxNumber ?? null,
  };
  return INVOICE_DETAIL_FIELDS.filter((field) => !details[field]?.trim());
}

/**
 * Fills in the contractor's own missing details. What is already there stays: a contractor who
 * could change it could make it fit any invoice, and it is printed on their orders.
 */
export async function fillInSellerDetails(
  input: { memberId: string; values: Partial<Record<InvoiceDetailField, string>> },
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  const { memberId, values } = input;

  await inTransaction(deps, async (tx) => {
    const missing = await getMissingSellerDetails(memberId, tx);
    if (missing.length === 0) return;

    const data = Object.fromEntries(
      missing.map((field) => [
        CONTRACTOR_KEYS[field].slice("contractor.".length),
        requiredValue(CONTRACTOR_KEYS, field, values[field] ?? ""),
      ]),
    );
    await tx.contractorProfile.upsert({
      where: { memberId },
      create: { memberId, ...data, updatedByMemberId: memberId },
      update: { ...data, updatedByMemberId: memberId },
    });
    await audit(tx, actor, {
      action: "contractor_profile.updated",
      targetType: "contractor_profile",
      targetId: memberId,
      after: { fields: Object.keys(data) },
    });
  });
}

/** An admin has looked at what the contractor entered and found it right. */
export async function confirmSellerDetails(
  memberId: string,
  actor: ActorContext,
  deps: ContractDeps = {},
) {
  await inTransaction(deps, async (tx) => {
    const { count } = await tx.contractorProfile.updateMany({
      where: { memberId, updatedByMemberId: memberId },
      data: { updatedByMemberId: actor.actorMemberId },
    });
    if (count === 0) return;
    await audit(tx, actor, {
      action: "contractor_profile.confirmed",
      targetType: "contractor_profile",
      targetId: memberId,
    });
  });
}

function requiredValue(
  keys: Record<InvoiceDetailField, ContractFieldKey>,
  field: InvoiceDetailField,
  raw: string,
) {
  const value = normalizeField(keys[field], raw);
  // Tax numbers differ by country, but none is as short as a typo or a "none".
  if (!value || (field === "taxNumber" && value.replace(/\D/g, "").length < 5)) {
    throw new ContractError("invalid_field");
  }
  return value;
}
