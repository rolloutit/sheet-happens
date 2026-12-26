import type { WorkSchedulePresetValue } from "@/src/lib/work-schedules";

/**
 * The accountant's payslips arrive as one PDF, a page per person. These are the shapes the server's
 * reading of it and the admin's review of it share, and the rules the review runs on in the browser.
 */

export const PAYSLIP_BATCH_MAX_BYTES = 10 * 1024 * 1024;

/** Why a row needs a look. Each one has a sentence of its own in the messages. */
export const PAYSLIP_BATCH_REASONS = [
  // Nobody was found.
  "unreadable",
  "name_missing",
  "no_match",
  "no_wage",
  "contractor",
  "archived",
  "several_people",
  // Somebody was found, but it may be another person.
  "partial_name",
  "name_changed",
  "tax_id_differs",
  "same_person_twice",
  // The person is clear, the rest is not.
  "month_missing",
  "future_month",
  "other_month",
  "already_uploaded",
  "inactive",
  "several_pages",
  "other_employer",
] as const;

export type PayslipBatchReason = (typeof PAYSLIP_BATCH_REASONS)[number];

/** About who the page belongs to: settled once an admin picks the person. */
const IDENTITY_REASONS: ReadonlySet<PayslipBatchReason> = new Set([
  "unreadable",
  "name_missing",
  "no_match",
  "no_wage",
  "contractor",
  "archived",
  "several_people",
  "partial_name",
  "name_changed",
  "tax_id_differs",
  "same_person_twice",
  "inactive",
]);

export type PayslipBatchItem = {
  /** Page numbers in the uploaded PDF, from 1. */
  pages: number[];
  printedName: string | null;
  /** `YYYY-MM`, as printed. */
  month: string | null;
  memberId: string | null;
  reasons: PayslipBatchReason[];
  /** Whether the row is ticked when the review opens. */
  selected: boolean;
  /** What a new employee's form starts with; null where adding one is not the answer. */
  newEmployee: { firstName: string; lastName: string; startDate: string } | null;
};

export type PayslipBatchEmployee = { id: string; name: string; email: string; active: boolean };

export type PayslipBatchReview = {
  items: PayslipBatchItem[];
  /** The month most pages are of. */
  month: string | null;
  employees: PayslipBatchEmployee[];
  /** The payslips that are already there for the months in the file. */
  uploaded: Array<{ memberId: string; month: string }>;
};

export type PayslipBatchNewEmployee = {
  firstName: string;
  lastName: string;
  email: string;
  startDate: string;
  preset: WorkSchedulePresetValue;
};

/** One line of what the admin confirmed. */
export type PayslipBatchDecision = {
  pages: number[];
  month: string;
  /** The admin saw that this month is taken and wants it replaced. */
  replace: boolean;
} & ({ memberId: string } | { newEmployee: PayslipBatchNewEmployee });

export type PayslipBatchRow = {
  item: PayslipBatchItem;
  selected: boolean;
  memberId: string | null;
  month: string | null;
  newEmployee: PayslipBatchNewEmployee | null;
};

export type PayslipBatchRowStatus = "matched" | "check" | "unmatched";

export type PayslipBatchRowView = {
  status: PayslipBatchRowStatus;
  reasons: PayslipBatchReason[];
  /** The admin chose somebody else than the app did. */
  chosenByHand: boolean;
  replaces: boolean;
  /** Everything an upload needs is there. */
  ready: boolean;
};

export function payslipBatchRows(review: PayslipBatchReview): PayslipBatchRow[] {
  return review.items.map((item) => ({
    item,
    selected: item.selected,
    memberId: item.memberId,
    month: item.month,
    newEmployee: null,
  }));
}

/** What each row looks like now, after whatever the admin has changed in any of them. */
export function viewPayslipBatchRows(
  rows: readonly PayslipBatchRow[],
  uploaded: PayslipBatchReview["uploaded"],
): PayslipBatchRowView[] {
  return rows.map((row) => {
    const { item, memberId, month, newEmployee } = row;
    const chosenByHand = Boolean(newEmployee) || (memberId !== null && memberId !== item.memberId);
    const replaces = uploaded.some(
      (payslip) => payslip.memberId === memberId && payslip.month === month,
    );
    const twice =
      row.selected &&
      memberId !== null &&
      rows.some(
        (other) =>
          other !== row &&
          other.selected &&
          other.memberId === memberId &&
          other.month === month &&
          month !== null,
      );

    const reasons = item.reasons.filter((reason) => {
      if (reason === "already_uploaded" || reason === "same_person_twice") return false;
      if (reason === "month_missing") return month === null;
      return !(chosenByHand && IDENTITY_REASONS.has(reason));
    });
    // Two pages of one person stay marked, also once only one of them is ticked.
    if (twice || (item.reasons.includes("same_person_twice") && !chosenByHand)) {
      reasons.unshift("same_person_twice");
    }
    if (replaces) reasons.push("already_uploaded");

    const found = memberId !== null || newEmployee !== null;
    const isIncomplete = newEmployee !== null && !isCompleteNewEmployee(newEmployee);
    return {
      status: !found ? "unmatched" : reasons.length > 0 || isIncomplete ? "check" : "matched",
      reasons,
      chosenByHand,
      replaces,
      ready: month !== null && !twice && (newEmployee ? !isIncomplete : memberId !== null),
    };
  });
}

/**
 * The rule the invitation form has (Zod's own). The server checks the same one, so an address it would
 * refuse holds back its own row here instead of the whole upload there.
 */
export const NEW_EMPLOYEE_EMAIL =
  /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

export function isCompleteNewEmployee(employee: PayslipBatchNewEmployee) {
  return Boolean(
    employee.firstName.trim() &&
    employee.lastName.trim() &&
    NEW_EMPLOYEE_EMAIL.test(employee.email.trim()) &&
    employee.startDate,
  );
}

/** The active employees who have no payslip for the month, neither here nor uploaded before. */
export function employeesWithoutPayslip(
  review: PayslipBatchReview,
  rows: readonly PayslipBatchRow[],
): PayslipBatchEmployee[] {
  if (!review.month) return [];
  const has = new Set([
    ...rows.filter((row) => row.month === review.month).map((row) => row.memberId),
    ...review.uploaded
      .filter((payslip) => payslip.month === review.month)
      .map((payslip) => payslip.memberId),
  ]);
  return review.employees.filter((employee) => employee.active && !has.has(employee.id));
}

export function toPayslipBatchDecisions(
  rows: readonly PayslipBatchRow[],
  views: readonly PayslipBatchRowView[],
): PayslipBatchDecision[] {
  return rows.flatMap((row, index): PayslipBatchDecision[] => {
    const view = views[index]!;
    if (!row.selected || !view.ready || !row.month) return [];
    const common = { pages: row.item.pages, month: row.month, replace: view.replaces };
    if (row.newEmployee) return [{ ...common, newEmployee: row.newEmployee }];
    return row.memberId ? [{ ...common, memberId: row.memberId }] : [];
  });
}

/** Whether the admin gets to choose the person: not where the app is sure of them. */
export function isPayslipPersonOpen(item: PayslipBatchItem) {
  return (
    item.memberId === null ||
    item.reasons.some((reason) => reason !== "inactive" && IDENTITY_REASONS.has(reason))
  );
}

/** The row with its person, month or new employee changed, ticked once nothing speaks against it. */
export function changePayslipBatchRow(
  row: PayslipBatchRow,
  change: Partial<Pick<PayslipBatchRow, "memberId" | "month" | "newEmployee">>,
  uploaded: PayslipBatchReview["uploaded"],
): PayslipBatchRow {
  const next = { ...row, ...change };
  if (change.memberId) next.newEmployee = null;
  if (change.newEmployee) next.memberId = null;
  const isTaken = uploaded.some(
    (payslip) => payslip.memberId === next.memberId && payslip.month === next.month,
  );
  // Choosing the month of an uncertain person does not settle who the person is.
  const isGuess = next.memberId !== null && next.memberId === row.item.memberId;
  const hasPerson =
    next.newEmployee !== null ||
    (next.memberId !== null &&
      !(change.memberId === undefined && isGuess && isPayslipPersonOpen(row.item)));
  // Editing a field of the form must not tick a row the admin has unticked.
  const editsForm = Boolean(row.newEmployee && change.newEmployee);
  return { ...next, selected: editsForm ? row.selected : hasPerson && !isTaken };
}
