import { describe, expect, it } from "vitest";

import {
  createCostFreeReportSnapshot,
  createInternalReportSnapshot,
} from "@/src/server/reports/report-snapshot.fixture";

import { applyReportLineEdits, parseReportLineEdits } from "./report-line-edits";

describe("parseReportLineEdits", () => {
  it("accepts valid description and duration overlays", () => {
    expect(
      parseReportLineEdits(
        JSON.stringify([{ id: "entry-1", description: "Edited", durationMinutes: 90 }]),
      ),
    ).toEqual([{ id: "entry-1", description: "Edited", durationMinutes: 90 }]);
  });

  it("accepts a removal on its own and keeps it beside other overlays", () => {
    expect(
      parseReportLineEdits(
        JSON.stringify([
          { id: "entry-1", removed: true },
          { id: "entry-2", removed: true, description: "Kept for a restore" },
        ]),
      ),
    ).toEqual([
      { id: "entry-1", removed: true },
      { id: "entry-2", removed: true, description: "Kept for a restore" },
    ]);
  });

  it("ignores a removal flag that is not literally true", () => {
    expect(
      parseReportLineEdits(
        JSON.stringify([
          { id: "entry-1", removed: "true" },
          { id: "entry-2", removed: false },
          { id: "entry-3", removed: 1 },
        ]),
      ),
    ).toEqual([]);
  });

  it("drops malformed and out-of-range overlays", () => {
    expect(
      parseReportLineEdits(
        JSON.stringify([
          { id: "entry-1", durationMinutes: 1_441 },
          { id: "entry-2", durationMinutes: 60.5 },
          { description: "Missing id" },
        ]),
      ),
    ).toEqual([]);
  });
});

describe("applyReportLineEdits", () => {
  it("updates only matching report lines and recalculates cost-free totals", () => {
    const snapshot = createCostFreeReportSnapshot();
    const target = snapshot.lines[0]!;
    const result = applyReportLineEdits(snapshot, [
      { id: target.id, description: "Edited work", durationMinutes: 30 },
      { id: "not-in-the-report", durationMinutes: 1_000 },
    ]);

    expect(result.lines[0]).toMatchObject({ description: "Edited work", durationMinutes: 30 });
    expect(result.summary.totalMinutes).toBe(
      snapshot.summary.totalMinutes - target.durationMinutes + 30,
    );
  });

  it("leaves removed lines out of the lines, totals and groups", () => {
    const snapshot = createCostFreeReportSnapshot();
    const target = snapshot.lines[0]!;
    const result = applyReportLineEdits(snapshot, [
      // A removal wins over an edit on the same row.
      { id: target.id, durationMinutes: 30, removed: true },
    ]);

    expect(result.lines.map((line) => line.id)).not.toContain(target.id);
    expect(result.lines).toHaveLength(snapshot.lines.length - 1);
    expect(result.summary.totalMinutes).toBe(
      snapshot.summary.totalMinutes - target.durationMinutes,
    );
    expect(result.summary.entryCount).toBe(snapshot.summary.entryCount - 1);
    expect(result.groups.reduce((total, group) => total + group.totalMinutes, 0)).toBe(
      result.summary.totalMinutes,
    );
  });

  it("returns an empty report when every line is removed", () => {
    const snapshot = createCostFreeReportSnapshot();
    const result = applyReportLineEdits(
      snapshot,
      snapshot.lines.map((line) => ({ id: line.id, removed: true as const })),
    );

    expect(result.lines).toEqual([]);
    expect(result.groups).toEqual([]);
    expect(result.summary).toMatchObject({ totalMinutes: 0, entryCount: 0, peopleCount: 0 });
  });

  it("drops a removed line's amount from the internal currency totals", () => {
    const snapshot = createInternalReportSnapshot();
    const target = snapshot.lines.find((line) => line.amount && line.currencyCode)!;
    const result = applyReportLineEdits(snapshot, [{ id: target.id, removed: true }]);

    if (result.mode !== "INTERNAL") throw new Error("Expected an internal report.");

    const before = snapshot.summary.currencyTotals.find(
      (total) => total.currencyCode === target.currencyCode,
    )!;
    const after = result.summary.currencyTotals.find(
      (total) => total.currencyCode === target.currencyCode,
    );

    expect(Number(after?.amount ?? 0)).toBeCloseTo(Number(before.amount) - Number(target.amount));
  });

  it("recalculates internal amounts when hours change", () => {
    const snapshot = createInternalReportSnapshot();
    const target = snapshot.lines.find((line) => line.rate)!;
    const result = applyReportLineEdits(snapshot, [{ id: target.id, durationMinutes: 60 }]);

    expect(result.mode).toBe("INTERNAL");
    if (result.mode !== "INTERNAL") throw new Error("Expected an internal report.");

    expect(result.lines.find((line) => line.id === target.id)?.amount).toBe(
      target.rate!.hourlyRate,
    );
  });

  it("accepts a billable correction on its own, as a boolean only", () => {
    expect(
      parseReportLineEdits(
        JSON.stringify([
          { id: "a", billable: false },
          { id: "b", billable: "no" },
        ]),
      ),
    ).toEqual([{ id: "a", billable: false }]);
  });

  it("recounts non-billable hours and drops the line from a billable-only report", () => {
    const source = createCostFreeReportSnapshot();
    const [line] = source.lines;
    const edits = [{ id: line!.id, billable: false }];
    const all = applyReportLineEdits(source, edits);

    expect(all.lines).toHaveLength(source.lines.length);
    expect(all.summary.nonBillableMinutes).toBe(line!.durationMinutes);
    expect(all.summary.totalMinutes).toBe(source.summary.totalMinutes);

    const billable = applyReportLineEdits(
      {
        ...source,
        filters: { ...source.filters, billing: "billable" },
      },
      edits,
    );

    expect(billable.lines.map((kept) => kept.id)).not.toContain(line!.id);
    expect(billable.summary.nonBillableMinutes).toBe(0);
  });

  it("never makes a line on an internal project billable", () => {
    const source = createCostFreeReportSnapshot();
    const [line] = source.lines;
    const internal = {
      ...line!,
      billable: false,
      project: { ...line!.project, isInternal: true },
    };
    const edited = applyReportLineEdits({ ...source, lines: [internal] }, [
      { id: line!.id, billable: true },
    ]);

    expect(edited.lines[0]?.billable).toBe(false);
  });
});
