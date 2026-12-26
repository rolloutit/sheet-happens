import { isTerminationKind, type ContractKind, type TerminationKind } from "@/src/lib/contracts";
import { personLinks } from "@/src/lib/person-links";
import { ratesHref } from "@/src/lib/rates-tabs";
import type { AmendmentStatusRow, ContractSummary, OrderStatusRow } from "@/src/server/contracts";

/**
 * Whose details a document needs: with an assignment it is an order, without one an amendment, unless
 * it says that it ends the employment.
 */
export type ContractOwner = {
  memberId: string;
  assignmentId: string | null;
  termination?: TerminationKind;
};

export type ContractPay = { amount: string; currencyCode: string; effectiveFrom: string };

/** One pay of one person, as much of it as making or uploading its document takes. */
export type ContractSubject = ContractOwner & {
  kind: ContractKind;
  memberName: string;
  projectName: string | null;
  pay: ContractPay;
};

/** A line of either list on the rates page. */
export type ContractRow = Omit<ContractSubject, "pay"> &
  Pick<
    OrderStatusRow,
    "isCurrent" | "ended" | "document" | "amountDiffers" | "previousDiffers" | "history"
  > & {
    key: string;
    projectColorToken: string | null;
    /** Null for an employee whose salary nobody has entered. */
    pay: ContractPay | null;
    state: AmendmentStatusRow["state"];
    /** Every salary on record, the oldest first. An order has none. */
    salaries: AmendmentStatusRow["periods"];
  };

export function orderRow(row: OrderStatusRow): ContractRow {
  const { memberId, memberName, assignmentId, projectName, projectColorToken } = row;
  const { amount, currencyCode, effectiveFrom } = row;
  return {
    ...{ kind: "order", key: `${assignmentId}:${effectiveFrom}`, salaries: [] },
    ...{ memberId, memberName, assignmentId, projectName, projectColorToken },
    pay: { amount, currencyCode, effectiveFrom },
    ...statusOf(row),
  };
}

export function amendmentRow(row: AmendmentStatusRow): ContractRow {
  const { memberId, memberName, salary, effectiveFrom, periods } = row;
  return {
    ...{ kind: "amendment", key: `${memberId}:${effectiveFrom ?? ""}`, salaries: periods },
    ...{ memberId, memberName, assignmentId: null, projectName: null, projectColorToken: null },
    pay: salary && effectiveFrom ? { ...salary, effectiveFrom } : null,
    ...statusOf(row),
  };
}

function statusOf<Row extends AmendmentStatusRow | OrderStatusRow>(row: Row) {
  const { isCurrent, ended, state, document, amountDiffers, previousDiffers, history } = row;
  return { isCurrent, ended, state, document, amountDiffers, previousDiffers, history };
}

/** A document can be about an earlier pay than the row it is listed under. */
export function payOf({ amount, currencyCode, effectiveFrom }: ContractSummary): ContractPay {
  return { amount, currencyCode, effectiveFrom };
}

/** "Kiss Anna, Atlas" for an order, "Kiss Anna" for an amendment. */
export function subjectName({
  memberName,
  projectName,
}: Pick<ContractSubject, "memberName" | "projectName">) {
  return projectName ? `${memberName}, ${projectName}` : memberName;
}

/** Where the list is that a document is on. */
export const listRoute = ({ kind, memberId }: { kind: ContractKind; memberId: string }) =>
  isTerminationKind(kind)
    ? personLinks.termination(memberId)
    : ratesHref(kind === "order" ? "orders" : "salaries");
