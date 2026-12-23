import { applyReportLineEdits, type ReportLineEdit } from "@/src/lib/report-line-edits";

import {
  getReportExclusions,
  getTimeEntryReportSnapshot,
  type ReportFiltersInput,
  type ReportSnapshot,
  type ReportSnapshotDeps,
} from "./reports";

/**
 * The report with the workspace's unsaved corrections laid over it, for the export and its preview.
 *
 * A correction can move a line across the billing filter in either direction. A line that moves in is
 * not among the rows the filter reads, so with such a correction the read covers all of them and the
 * filter is applied afterwards, to the corrected lines. What the report left out is still counted
 * under the filter it shows.
 */
export async function getEditedTimeEntryReportSnapshot(
  input: ReportFiltersInput,
  edits: ReportLineEdit[],
  deps: ReportSnapshotDeps = {},
): Promise<ReportSnapshot> {
  const billing = input.billing ?? "all";

  if (billing === "all" || edits.every((edit) => edit.billable === undefined)) {
    return applyReportLineEdits(await getTimeEntryReportSnapshot(input, deps), edits);
  }

  const [snapshot, exclusions] = await Promise.all([
    getTimeEntryReportSnapshot({ ...input, billing: "all" }, deps),
    getReportExclusions(input, deps),
  ]);

  return applyReportLineEdits(
    { ...snapshot, exclusions, filters: { ...snapshot.filters, billing } } as ReportSnapshot,
    edits,
  );
}
