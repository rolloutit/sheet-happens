import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  transferredWorkday: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  publicHolidayYear: { findMany: vi.fn(), upsert: vi.fn() },
  publicHoliday: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
  $transaction: vi.fn(async (operations: unknown[]) => operations),
}));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));

const {
  fetchPublicHolidays,
  getPublicHolidaysInRange,
  refreshStalePublicHolidays,
  resetHolidayFetchState,
  syncPublicHolidayYear,
} = await import("./holidays");

const nagerPayload = [
  {
    date: "2026-10-23",
    localName: "Nemzeti ünnep",
    name: "1956 Revolution Memorial Day",
    global: true,
    types: ["Public"],
  },
  {
    date: "2026-12-31",
    localName: "Szilveszter",
    name: "New Year's Eve",
    global: true,
    types: ["Observance"],
  },
  {
    date: "2026-05-01",
    localName: "Regional",
    name: "Regional day",
    global: false,
    types: ["Public"],
  },
];

function jsonFetch(body: unknown, status = 200) {
  return vi.fn(
    async () => new Response(JSON.stringify(body), { status }),
  ) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHolidayFetchState();
  db.publicHoliday.findMany.mockResolvedValue([]);
});

describe("fetchPublicHolidays", () => {
  it("keeps only nationwide public holidays of the requested year", async () => {
    const fetcher = jsonFetch(nagerPayload);

    await expect(
      fetchPublicHolidays(2026, { fetch: fetcher, baseUrl: "https://api.test" }),
    ).resolves.toEqual([
      { date: "2026-10-23", localName: "Nemzeti ünnep", name: "1956 Revolution Memorial Day" },
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.test/PublicHolidays/2026/HU",
      expect.anything(),
    );
  });

  it("throws on a failed response", async () => {
    await expect(fetchPublicHolidays(2026, { fetch: jsonFetch({}, 503) })).rejects.toThrow("503");
  });
});

describe("Christmas Eve", () => {
  // December as Nager.Date publishes it since v2.45.9: Act LXXII of 2026 made the 24th a public
  // holiday from 2026 on. Nothing here special-cases the date; the API's list is the authority.
  const decemberPayload = [
    {
      date: "2026-12-24",
      localName: "Szenteste",
      name: "Christmas Eve",
      global: true,
      types: ["Public"],
    },
    {
      date: "2026-12-25",
      localName: "Karácsony",
      name: "Christmas Day",
      global: true,
      types: ["Public"],
    },
    {
      date: "2026-12-26",
      localName: "Karácsony másnapja",
      name: "St. Stephen's Day",
      global: true,
      types: ["Public"],
    },
  ];

  it("is kept as a public holiday once the API lists it", async () => {
    await expect(
      fetchPublicHolidays(2026, { fetch: jsonFetch(decemberPayload) }),
    ).resolves.toContainEqual({
      date: "2026-12-24",
      localName: "Szenteste",
      name: "Christmas Eve",
    });
  });

  it("replaces a year cached before the API listed it", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");

    await expect(
      syncPublicHolidayYear(2026, { fetch: jsonFetch(decemberPayload), now }),
    ).resolves.toBe(3);

    expect(db.publicHoliday.deleteMany).toHaveBeenCalledWith({ where: { year: 2026 } });
    expect(db.publicHoliday.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          {
            date: new Date("2026-12-24T00:00:00.000Z"),
            year: 2026,
            localName: "Szenteste",
            name: "Christmas Eve",
            fetchedAt: now,
          },
        ]),
      }),
    );
  });
});

describe("getPublicHolidaysInRange", () => {
  it("does not touch the network for a cached year", async () => {
    db.publicHolidayYear.findMany.mockResolvedValue([{ year: 2026 }]);
    db.publicHoliday.findMany.mockResolvedValue([
      {
        date: new Date("2026-10-23T00:00:00.000Z"),
        localName: "Nemzeti ünnep",
        name: "National day",
      },
    ]);
    const fetcher = jsonFetch(nagerPayload);

    await expect(
      getPublicHolidaysInRange("2026-10-01", "2026-10-31", { fetch: fetcher }),
    ).resolves.toEqual([{ date: "2026-10-23", localName: "Nemzeti ünnep", name: "National day" }]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fetches each uncached year of the range and stores it", async () => {
    db.publicHolidayYear.findMany.mockResolvedValue([{ year: 2026 }]);
    const fetcher = jsonFetch([]);

    await getPublicHolidaysInRange("2026-12-28", "2027-01-03", { fetch: fetcher });

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("/PublicHolidays/2027/HU"),
      expect.anything(),
    );
    expect(db.publicHolidayYear.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { year: 2027 } }),
    );
  });

  it("never fetches years far from today, however wide the range", async () => {
    db.publicHolidayYear.findMany.mockResolvedValue([]);
    const fetcher = jsonFetch([]);

    await getPublicHolidaysInRange("0001-01-01", "9999-12-31", {
      fetch: fetcher,
      now: new Date("2026-10-08T00:00:00.000Z"),
    });

    expect(fetcher).toHaveBeenCalledTimes(11);
  });

  it("keeps working when the API is down", async () => {
    db.publicHolidayYear.findMany.mockResolvedValue([]);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      getPublicHolidaysInRange("2026-10-01", "2026-10-31", { fetch: jsonFetch({}, 500) }),
    ).resolves.toEqual([]);
    expect(error).toHaveBeenCalled();
    expect(db.publicHolidayYear.upsert).not.toHaveBeenCalled();
  });
});

describe("an API outage", () => {
  it("costs one attempt per year, not one per request, until the back-off passes", async () => {
    db.publicHolidayYear.findMany.mockResolvedValue([]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetcher = jsonFetch({}, 503);
    const at = (iso: string) => ({ fetch: fetcher, now: new Date(iso) });

    await getPublicHolidaysInRange("2026-10-01", "2026-10-31", at("2026-10-08T10:00:00.000Z"));
    await getPublicHolidaysInRange("2026-10-01", "2026-10-31", at("2026-10-08T10:05:00.000Z"));
    expect(fetcher).toHaveBeenCalledTimes(1);

    await getPublicHolidaysInRange("2026-10-01", "2026-10-31", at("2026-10-08T10:11:00.000Z"));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("shares one fetch between concurrent requests for the same year", async () => {
    db.publicHolidayYear.findMany.mockResolvedValue([]);
    const fetcher = jsonFetch([]);

    await Promise.all([
      getPublicHolidaysInRange("2026-10-01", "2026-10-31", { fetch: fetcher }),
      getPublicHolidaysInRange("2026-11-01", "2026-11-30", { fetch: fetcher }),
    ]);

    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("refreshStalePublicHolidays", () => {
  it("refreshes only the years that are missing or older than 30 days", async () => {
    const now = new Date("2026-10-08T10:00:00.000Z");
    db.publicHolidayYear.findMany.mockResolvedValue([
      { year: 2026, fetchedAt: new Date("2026-10-01T00:00:00.000Z") },
    ]);
    const fetcher = jsonFetch([]);

    await expect(refreshStalePublicHolidays({ fetch: fetcher, now })).resolves.toBe(1);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/2027/HU"), expect.anything());
  });
});

describe("transferred days off", () => {
  it("come back among the days off, marked as not a public holiday", async () => {
    db.publicHolidayYear.findMany.mockResolvedValue([{ year: 2026 }]);
    db.publicHoliday.findMany.mockResolvedValue([
      {
        date: new Date("2026-08-20T00:00:00.000Z"),
        localName: "Az államalapítás ünnepe",
        name: "State Foundation Day",
      },
    ]);
    db.transferredWorkday.findMany.mockResolvedValueOnce([
      {
        workedDate: new Date("2026-08-08T00:00:00.000Z"),
        restDate: new Date("2026-08-21T00:00:00.000Z"),
      },
    ]);

    const days = await getPublicHolidaysInRange("2026-08-01", "2026-08-31");

    expect(days.map(({ date, transferred }) => [date, transferred ?? false])).toEqual([
      ["2026-08-20", false],
      ["2026-08-21", true],
    ]);
  });
});
