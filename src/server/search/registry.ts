import { assignments, people, projectGroups, projects, rates } from "./providers/directory";
import { declaredHours, ownDeclaredHours, ownTimeEntries, timeEntries } from "./providers/entries";
import { attendanceExports, reportExports } from "./providers/exports";
import { manualTopics } from "./providers/manual";
import { ownInvoices, ownLeave, ownPayslips, ownTimesheets } from "./providers/own";
import { allowances, invoices, leave, payslips, timesheets } from "./providers/records";
import type { SearchProvider } from "./types";

/** Everything searchable. A new kind of result is a provider and a line here. */
export const searchProviders: readonly SearchProvider[] = [
  ownLeave,
  ownPayslips,
  ownTimesheets,
  ownInvoices,
  ownDeclaredHours,
  ownTimeEntries,
  people,
  projects,
  projectGroups,
  assignments,
  rates,
  payslips,
  timesheets,
  invoices,
  leave,
  allowances,
  declaredHours,
  reportExports,
  attendanceExports,
  timeEntries,
  manualTopics,
];
