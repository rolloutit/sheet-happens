import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { readPayslipBaseSalary } from "@/src/server/payslips/base-salary";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";
import { formatDateOnly } from "@/src/server/time-tracking/dates";

import { SalaryError } from "./errors";
import { listSalaryPeriods, setBaseSalary, type ActorContext } from "./salaries";

/**
 * The first base salary of everybody who has none, as their latest payslip states it. Only an offer:
 * an admin looks at it, and what they save is what counts.
 *
 * Not exported from the index, so that reading a salary never loads the PDF reader. Admin only, like
 * the rest of this module.
 */

/** A payslip here is always in forints. */
const CURRENCY = "HUF";
/** People whose files are read at the same time. */
const READERS = 4;

export type PayslipSalary = {
  /** Gross, a month, like `654321.00`. */
  amount: string;
  currencyCode: string;
  /** Of the latest payslip, like `2026-11`. */
  month: string;
  /** From when it is this much, as far as the payslips tell. */
  validFrom: string;
  /**
   * Why that day. `change`: the payslip of the month before states another salary. `employment`: they
   * were hired in the month of the first payslip. `first_payslip`: it was this much then already, and
   * may have been before.
   */
  basis: "change" | "employment" | "first_payslip";
  /** Nothing was paid of it on the latest payslip. */
  isUnpaid: boolean;
};

export type SalaryProposal = {
  memberId: string;
  memberName: string;
} & (
  | { status: "found"; salary: PayslipSalary }
  /** `unreadable`: also when the payslip states no monthly salary, or is of another person or month. */
  | { status: "no_payslip" | "unreadable"; month: string | null }
);

export type FirstSalary = { memberId: string; validFrom: string; amount: string };

type Deps = { tx?: Prisma.TransactionClient; storage?: ObjectStorage };

/** Only reads. The payslips of one person are read back to where the salary was another one. */
export async function listSalaryProposals(
  deps: Deps & { memberIds?: readonly string[] } = {},
): Promise<SalaryProposal[]> {
  const tx = deps.tx ?? prisma;
  const employees = await tx.member.findMany({
    where: {
      ...(deps.memberIds ? { id: { in: [...deps.memberIds] } } : {}),
      ...{ currentProfile: "EMPLOYEE", deletedAt: null, anonymizedAt: null },
    },
    select: {
      ...{ id: true, displayName: true, firstName: true, lastName: true },
      employmentSchedules: { orderBy: { validFrom: "asc" }, take: 1, select: { validFrom: true } },
      payslips: {
        where: { document: { status: "AVAILABLE", deletedAt: null } },
        orderBy: { periodStart: "desc" },
        select: {
          periodStart: true,
          document: { select: { storageBucket: true, storageKey: true } },
        },
      },
    },
  });
  const known = await listSalaryPeriods(
    tx,
    employees.map(({ id }) => id),
  );
  const missing = employees
    .filter(({ id }) => !known.has(id))
    .sort((left, right) => left.displayName.localeCompare(right.displayName, "hu"));

  const storage = deps.storage ?? getObjectStorage();
  const proposals: SalaryProposal[] = [];
  const waiting = [...missing.entries()];
  await Promise.all(
    Array.from({ length: READERS }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [index, employee] = next;
        proposals[index] = await proposeSalary(employee, storage);
      }
    }),
  );
  return proposals;
}

type Employee = {
  id: string;
  displayName: string;
  firstName: string;
  lastName: string;
  employmentSchedules: { validFrom: Date }[];
  payslips: { periodStart: Date; document: { storageBucket: string; storageKey: string } }[];
};

async function proposeSalary(owner: Employee, storage: ObjectStorage): Promise<SalaryProposal> {
  const member = { memberId: owner.id, memberName: owner.displayName };
  const read = async ({ periodStart, document }: Employee["payslips"][number]) => {
    try {
      const { body } = await storage.getObject({
        ...{ bucket: document.storageBucket, key: document.storageKey },
      });
      const month = monthOf(periodStart);
      return await readPayslipBaseSalary(new Uint8Array(body), { owner, month });
    } catch {
      return null;
    }
  };

  const [latest, ...earlier] = owner.payslips;
  if (!latest) return { ...member, status: "no_payslip", month: null };
  const salary = await read(latest);
  const month = monthOf(latest.periodStart);
  // An older one is not taken instead: the salary may have changed since.
  if (!salary) return { ...member, status: "unreadable", month };

  let first = month;
  let basis: PayslipSalary["basis"] = "first_payslip";
  for (const payslip of earlier) {
    const before = await read(payslip);
    // One that cannot be read says nothing, and an older one still may.
    if (!before) continue;
    const beforeMonth = monthOf(payslip.periodStart);
    if (before.cents !== salary.cents) {
      // With a month missing in between, the change may have been in that one.
      if (nextMonth(beforeMonth) === first) basis = "change";
      break;
    }
    first = beforeMonth;
  }

  const [schedule] = owner.employmentSchedules;
  const employedSince = schedule ? formatDateOnly(schedule.validFrom) : null;
  const isHired = basis === "first_payslip" && employedSince?.slice(0, 7) === first;
  return {
    ...member,
    status: "found",
    salary: {
      ...{ amount: (salary.cents / 100).toFixed(2), currencyCode: CURRENCY, month },
      validFrom: isHired ? employedSince! : `${first}-01`,
      basis: isHired ? "employment" : basis,
      isUnpaid: salary.isUnpaid,
    },
  };
}

/** Saves what the admin confirmed: all of it or nothing. Never changes a salary that is there. */
export async function saveFirstSalaries(
  salaries: readonly FirstSalary[],
  actor: ActorContext,
  deps: Pick<Deps, "tx"> = {},
) {
  // Always in the same order, so that two admins saving at once wait for each other.
  const ordered = [...salaries].sort((left, right) => (left.memberId < right.memberId ? -1 : 1));
  const work = async (tx: Prisma.TransactionClient) => {
    for (const { memberId, validFrom, amount } of ordered) {
      await setBaseSalary(
        tx,
        {
          ...{ memberId, validFrom, amount, currencyCode: CURRENCY },
          ...{ previous: null, onlyIfNone: true },
        },
        actor,
      );
    }
  };
  if (ordered.length === 0) throw new SalaryError("nothing_chosen");
  await (deps.tx ? work(deps.tx) : prisma.$transaction(work, { timeout: 30_000 }));
}

const monthOf = (date: Date) => formatDateOnly(date).slice(0, 7);

function nextMonth(month: string) {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
}
