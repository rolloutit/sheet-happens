import type { Route } from "next";

/** The page about one member: everything the admin pages know of them. */
export const personHref = (memberId: string) => `/admin/people/${memberId}` as Route;

/** The admin pages narrowed to one member, for the person page and the search to lead on to. */
export const personLinks = {
  /** The edit drawer, over the list of people. */
  edit: (memberId: string) => `/admin/people?member=${memberId}` as Route,
  /** The papers that end an employment. */
  termination: (memberId: string) => `${personHref(memberId)}/termination` as Route,
  rates: (memberId: string) => `/admin/rates?member=${memberId}` as Route,
  payslips: (memberId: string) => `/admin/payslips?employeeMemberId=${memberId}` as Route,
  /** The list hides the paid months unless asked. */
  timesheets: (memberId: string) =>
    `/admin/timesheets?contractor=${memberId}&includePaid=1` as Route,
  leave: (memberId: string) => `/admin/leave?member=${memberId}&hr=all` as Route,
  /** Without a month (`YYYY-MM-DD`, its first day) the report opens on the current one. */
  report: (memberId: string, month?: string) =>
    `/admin/reports?period=month${month ? `&anchor=${month}` : ""}&member=${memberId}` as Route,
};
