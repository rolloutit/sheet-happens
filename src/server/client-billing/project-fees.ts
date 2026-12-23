import { prisma } from "@/src/server/db/client";

import { ClientBillingError } from "./errors";
import {
  memberName,
  parseAmount,
  parseCurrency,
  parseDay,
  toIsoDay,
  type ActorContext,
} from "./values";

export type ProjectFeeRow = {
  id: string;
  feeDate: string;
  amount: string;
  currencyCode: string;
  note: string | null;
  createdByName: string;
};

export type AddProjectFeeInput = {
  projectId: string;
  feeDate: string;
  amount: string;
  currencyCode: string;
  note?: string | null;
};

type FeeDb = Pick<typeof prisma, "$transaction">;

/** The instalments of a project, newest first. */
export async function listProjectFees(
  projectId: string,
  deps: { db?: Pick<typeof prisma, "projectFee"> } = {},
): Promise<ProjectFeeRow[]> {
  const db = deps.db ?? prisma;
  const fees = await db.projectFee.findMany({
    where: { projectId },
    orderBy: [{ feeDate: "desc" }, { createdAt: "desc" }],
    include: {
      createdBy: { select: { displayName: true, firstName: true, lastName: true, email: true } },
    },
  });

  return fees.map((fee) => ({
    id: fee.id,
    feeDate: toIsoDay(fee.feeDate),
    amount: fee.amount.toString(),
    currencyCode: fee.currencyCode,
    note: fee.note,
    createdByName: memberName(fee.createdBy),
  }));
}

export async function addProjectFee(
  input: AddProjectFeeInput,
  actor: ActorContext,
  deps: { db?: FeeDb } = {},
) {
  const db = deps.db ?? prisma;
  const feeDate = parseDay(input.feeDate);
  const amount = parseAmount(input.amount);
  const currencyCode = parseCurrency(input.currencyCode);
  const note = input.note?.trim() || null;

  return db.$transaction(async (tx) => {
    const project = await tx.project.findUnique({
      where: { id: input.projectId },
      select: { isInternal: true, billingType: true, deletedAt: true },
    });
    if (!project || project.deletedAt) throw new ClientBillingError("not_found");
    if (project.isInternal) throw new ClientBillingError("internal_project");
    if (project.billingType !== "FIXED_FEE") throw new ClientBillingError("hourly_project");

    const fee = await tx.projectFee.create({
      data: {
        projectId: input.projectId,
        feeDate,
        amount,
        currencyCode,
        note,
        createdByMemberId: actor.actorMemberId,
      },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: {
        actorMemberId: actor.actorMemberId,
        action: "project_fee.created",
        targetType: "project_fee",
        targetId: fee.id,
        after: { projectId: input.projectId, feeDate: input.feeDate, amount, currencyCode, note },
        ...actor.requestMetadata,
      },
    });
    return { feeId: fee.id };
  });
}

export async function removeProjectFee(
  feeId: string,
  actor: ActorContext,
  deps: { db?: FeeDb } = {},
) {
  const db = deps.db ?? prisma;

  return db.$transaction(async (tx) => {
    const fee = await tx.projectFee.findUnique({ where: { id: feeId } });
    if (!fee) throw new ClientBillingError("not_found");

    const { count } = await tx.projectFee.deleteMany({ where: { id: feeId } });
    if (count === 0) throw new ClientBillingError("not_found");
    await tx.auditLog.create({
      data: {
        actorMemberId: actor.actorMemberId,
        action: "project_fee.deleted",
        targetType: "project_fee",
        targetId: fee.id,
        before: {
          projectId: fee.projectId,
          feeDate: toIsoDay(fee.feeDate),
          amount: fee.amount.toString(),
          currencyCode: fee.currencyCode,
          note: fee.note,
        },
        ...actor.requestMetadata,
      },
    });
  });
}
