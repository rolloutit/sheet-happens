import { firstSearchParam, idSearchParam, listSearchParam } from "@/src/lib/search-params";

import { addMonthsToDay } from "./values";

export type RevenueSearchParams = Partial<
  Record<"from" | "to" | "project" | "group" | "member", string | string[]>
>;

/** The period and scope in the address. Without a period it is last month, the one being invoiced. */
export function parseRevenueSearchParams(params: RevenueSearchParams, today: string) {
  const lastMonth = shiftMonth(today, -1);
  const from = readMonth(params.from);
  const to = readMonth(params.to);
  const [first, last] = [from ?? to ?? lastMonth, to ?? from ?? lastMonth].sort();

  return {
    from: first!,
    to: last!,
    projectIds: readIds(params.project),
    projectGroupIds: readIds(params.group),
    memberIds: readIds(params.member),
  };
}

/** The periods one click away. This year stops at this month: later fees are only planned. */
export function revenuePresets(today: string) {
  const year = Number(today.slice(0, 4));
  const thisMonth = today.slice(0, 7);
  const lastMonth = shiftMonth(today, -1);

  return [
    { id: "lastMonth", from: lastMonth, to: lastMonth },
    { id: "thisMonth", from: thisMonth, to: thisMonth },
    { id: "thisYear", from: `${year}-01`, to: thisMonth },
    { id: "lastYear", from: `${year - 1}-01`, to: `${year - 1}-12` },
  ] as const;
}

function shiftMonth(day: string, months: number) {
  return addMonthsToDay(`${day.slice(0, 7)}-01`, months).slice(0, 7);
}

/** `YYYY-MM` from the address, or null. */
export function readMonth(value: string | string[] | undefined) {
  const month = firstSearchParam(value);
  return /^20\d{2}-(0[1-9]|1[0-2])$/.test(month) ? month : null;
}

function readIds(value: string | string[] | undefined) {
  return listSearchParam(value).filter(idSearchParam);
}
