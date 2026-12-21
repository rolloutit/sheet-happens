import { vi } from "vitest";

/**
 * A small stateful stand-in for the Prisma calls the payslip reconciliation makes, so tests can
 * apply several statements one after another and look at what stays. Only for tests.
 */

type Statement = {
  memberId: string;
  payslipId: string;
  year: number;
  asOfMonth: Date;
  totalHalfDays: number;
  usedHalfDays: number;
  availableHalfDays: number;
  createdByMemberId?: string;
};
type Allowance = { memberId: string; year: number; halfDays: number; note: string | null };
type Leave = { memberId: string; startDate: string; endDate: string; dayPart: "FULL" | "MORNING" };
type MemberRow = {
  id: string;
  displayName: string;
  firstName: string;
  lastName: string;
  currentProfile: "EMPLOYEE" | "CONTRACTOR";
};
type PayslipRow = { id: string; employeeMemberId: string; periodStart: Date };

export type AuditRow = { action: string; targetId: string; before?: unknown; after?: unknown };

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

export function createInMemoryLeaveDb(seed: {
  members: MemberRow[];
  payslips?: PayslipRow[];
  leaves?: Leave[];
  allowances?: Allowance[];
}) {
  const state = {
    members: seed.members,
    payslips: [...(seed.payslips ?? [])],
    leaves: seed.leaves ?? [],
    allowances: [...(seed.allowances ?? [])],
    statements: [] as Statement[],
    audits: [] as AuditRow[],
  };

  const allowanceKey = (where: { memberId_year: { memberId: string; year: number } }) =>
    state.allowances.find(
      (row) =>
        row.memberId === where.memberId_year.memberId && row.year === where.memberId_year.year,
    );

  const tx = {
    $queryRaw: vi.fn(async () => []),
    member: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) => {
        const member = state.members.find((row) => row.id === where.id);
        return member ? { currentProfile: member.currentProfile } : null;
      }),
    },
    leave: {
      findMany: vi.fn(async ({ where }: { where: { memberId: string } }) =>
        state.leaves
          .filter((leave) => leave.memberId === where.memberId)
          .map((leave) => ({
            startDate: date(leave.startDate),
            endDate: date(leave.endDate),
            dayPart: leave.dayPart,
          })),
      ),
    },
    leaveAllowance: {
      findUnique: vi.fn(async ({ where }: { where: never }) => allowanceKey(where) ?? null),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: never;
          create: Allowance;
          update: Partial<Allowance>;
        }) => {
          const row = allowanceKey(where);
          if (row) Object.assign(row, update);
          else state.allowances.push({ ...create });
        },
      ),
      update: vi.fn(async ({ where, data }: { where: never; data: Partial<Allowance> }) => {
        Object.assign(allowanceKey(where)!, data);
      }),
    },
    leaveBalanceStatement: {
      findMany: vi.fn(async ({ where }: { where: { memberId: { in: string[] }; year: number } }) =>
        state.statements
          .filter((row) => where.memberId.in.includes(row.memberId) && row.year === where.year)
          .sort((left, right) => left.asOfMonth.getTime() - right.asOfMonth.getTime()),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { payslipId: string } }) =>
          state.statements.find((row) => row.payslipId === where.payslipId) ?? null,
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { payslipId: string };
          create: Statement;
          update: Partial<Statement>;
        }) => {
          const row = state.statements.find((entry) => entry.payslipId === where.payslipId);
          if (row) Object.assign(row, update);
          else state.statements.push({ ...create });
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { payslipId: string } }) => {
        state.statements = state.statements.filter((row) => row.payslipId !== where.payslipId);
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: AuditRow }) => {
        state.audits.push(data);
      }),
    },
  };

  const prisma = {
    $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
    payslip: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const payslip = state.payslips.find((row) => row.id === where.id);
        if (!payslip) return null;
        const employee = state.members.find((row) => row.id === payslip.employeeMemberId)!;
        return {
          id: payslip.id,
          periodStart: payslip.periodStart,
          employee,
          document: { storageBucket: "bucket", storageKey: `payslips/${payslip.id}.pdf` },
        };
      }),
    },
    member: {
      findMany: vi.fn(async () =>
        state.members
          .filter((member) => member.currentProfile === "EMPLOYEE")
          .map((member) => ({
            id: member.id,
            displayName: member.displayName,
            payslips: state.payslips
              .filter((payslip) => payslip.employeeMemberId === member.id)
              .sort((left, right) => right.periodStart.getTime() - left.periodStart.getTime())
              .slice(0, 1)
              .map(({ id }) => ({ id })),
          })),
      ),
    },
  };

  /** What `ON DELETE CASCADE` does when a payslip goes. */
  function removePayslip(payslipId: string) {
    state.payslips = state.payslips.filter((row) => row.id !== payslipId);
    state.statements = state.statements.filter((row) => row.payslipId !== payslipId);
  }

  return { state, tx, prisma, removePayslip };
}
