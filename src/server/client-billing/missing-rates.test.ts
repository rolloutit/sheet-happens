import { describe, expect, it } from "vitest";

import { getMissingClientRateSummary } from "./missing-rates";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** One person who joined on the 10th of November with a client rate from that day. */
function summary(entry: { localDate: string; source: string }) {
  return getMissingClientRateSummary("2026-12-05", {
    db: {
      timeEntry: {
        groupBy: async () => [
          {
            projectAssignmentId: "assignment",
            localDate: day(entry.localDate),
            source: entry.source,
            _sum: { durationMinutes: 6000 },
          },
        ],
      },
      projectAssignment: {
        findMany: async () => [
          {
            id: "assignment",
            validFrom: day("2026-11-10"),
            clientRates: [{ id: "rate", validFrom: day("2026-11-10"), validTo: null }],
          },
        ],
      },
    } as never,
  });
}

describe("getMissingClientRateSummary", () => {
  it("prices a declared month of someone who joined later in it", async () => {
    expect(await summary({ localDate: "2026-11-01", source: "DECLARED" })).toBeNull();
  });

  it("still reports tracked time before the first rate", async () => {
    expect(await summary({ localDate: "2026-11-09", source: "GRID" })).toEqual({
      monthStart: "2026-11-01",
      minutes: 6000,
      assignments: 1,
    });
  });
});
