import { beforeEach, describe, expect, it, vi } from "vitest";

import { createCostFreeReportSnapshot } from "./report-snapshot.fixture";

const { getReportExclusions, getTimeEntryReportSnapshot } = vi.hoisted(() => ({
  getReportExclusions: vi.fn(),
  getTimeEntryReportSnapshot: vi.fn(),
}));

vi.mock("./reports", () => ({ getReportExclusions, getTimeEntryReportSnapshot }));

const { getEditedTimeEntryReportSnapshot } = await import("./edited-report");

const source = createCostFreeReportSnapshot();
const [line] = source.lines;
const input = {
  periodStart: new Date("2026-07-01T00:00:00.000Z"),
  periodEnd: new Date("2026-07-31T00:00:00.000Z"),
  billing: "billable" as const,
};

const filteredExclusions = { declaredHours: { memberCount: 1, projectCount: 1 } };

beforeEach(() => {
  getReportExclusions.mockReset();
  getReportExclusions.mockResolvedValue(filteredExclusions);
  getTimeEntryReportSnapshot.mockReset();
  getTimeEntryReportSnapshot.mockResolvedValue({
    ...source,
    exclusions: { declaredHours: { memberCount: 9, projectCount: 9 } },
    lines: [
      { ...line!, id: "kept", billable: true },
      { ...line!, id: "becomes-billable", billable: false },
      { ...line!, id: "stays-out", billable: false },
    ],
  });
});

describe("getEditedTimeEntryReportSnapshot", () => {
  it("reads every line when a correction can move one into the filter", async () => {
    const snapshot = await getEditedTimeEntryReportSnapshot(input, [
      { id: "becomes-billable", billable: true },
    ]);

    expect(getTimeEntryReportSnapshot.mock.calls[0]?.[0]).toMatchObject({ billing: "all" });
    expect(snapshot.filters.billing).toBe("billable");
    expect(snapshot.lines.map((kept) => kept.id)).toEqual(["kept", "becomes-billable"]);
    expect(snapshot.summary.nonBillableMinutes).toBe(0);
    // Counted under the shown filter, not under the wider read.
    expect(getReportExclusions.mock.calls[0]?.[0]).toMatchObject({ billing: "billable" });
    expect(snapshot.exclusions).toEqual(filteredExclusions);
  });

  it("lets the query filter when no correction touches billing", async () => {
    await getEditedTimeEntryReportSnapshot(input, [{ id: "kept", description: "Reworded" }]);

    expect(getTimeEntryReportSnapshot.mock.calls[0]?.[0]).toMatchObject({ billing: "billable" });
  });
});
