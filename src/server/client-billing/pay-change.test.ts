import { beforeEach, describe, expect, it } from "vitest";

import { removeClientRatePeriod } from "./client-rates";
import { changePay, getPayChangeContext, type ChangePayInput } from "./pay-change";

/**
 * A database small enough to read: the tables the pay change touches, and a transaction that puts
 * everything back when the work inside it fails.
 */
type Period = {
  id: string;
  owner: string;
  validFrom: Date;
  validTo: Date | null;
  hourlyRate: string;
  currencyCode: string;
  note: string | null;
};

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const author = { displayName: "Admin", firstName: "", lastName: "", email: "admin@example.com" };

function createDb() {
  const tables = {
    client: [] as Period[],
    override: [] as Period[],
    default: [] as Period[],
    audit: [] as Array<{ action: string; before?: unknown; after?: unknown }>,
  };
  const project = {
    id: "project",
    name: "Project",
    isInternal: false,
    deletedAt: null as Date | null,
  };
  const member = {
    id: "member",
    email: "member@example.com",
    firstName: "",
    lastName: "",
    displayName: "Member",
    status: "ACTIVE",
    currentProfile: "CONTRACTOR",
    defaultCurrencyCode: "EUR",
    deletedAt: null as Date | null,
    anonymizedAt: null as Date | null,
  };
  const submitted = { ratePeriodId: "", assignmentFrom: "" };
  let sequence = 0;

  const read = (period: Period) => ({
    ...period,
    createdAt: day("2026-01-01"),
    createdBy: author,
  });
  const table = (name: "client" | "override" | "default", ownerKey: string) => ({
    findMany: async ({ where }: { where: Record<string, string> }) =>
      tables[name]
        .filter((period) => period.owner === where[ownerKey])
        .sort((left, right) => left.validFrom.getTime() - right.validFrom.getTime())
        .map(read),
    findUnique: async ({ where }: { where: { id: string } }) => {
      const found = tables[name].find((period) => period.id === where.id);
      return found ? { ...read(found), [ownerKey]: found.owner } : null;
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const created = {
        ...(data as Omit<Period, "id" | "owner">),
        id: `${name}-new-${(sequence += 1)}`,
        owner: data[ownerKey] as string,
      };
      tables[name].push(created);
      return { id: created.id };
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<Period> }) => {
      const found = tables[name].find((period) => period.id === where.id)!;
      Object.assign(found, data);
      return read(found);
    },
    delete: async ({ where }: { where: { id: string } }) => {
      tables[name] = tables[name].filter((period) => period.id !== where.id);
    },
  });
  const tx = {
    $queryRaw: async () => [],
    member: { findUnique: async () => member },
    projectAssignment: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === "assignment"
          ? {
              id: "assignment",
              memberId: "member",
              projectId: "project",
              member,
              project,
              clientRates: tables.client.map(read),
            }
          : where.id === "someone-else"
            ? { id: "someone-else", memberId: "other", projectId: "project", member, project }
            : null,
    },
    clientRatePeriod: table("client", "projectAssignmentId"),
    assignmentRatePeriod: table("override", "projectAssignmentId"),
    memberDefaultRatePeriod: table("default", "memberId"),
    timesheetSnapshotLine: {
      count: async ({
        where,
      }: {
        where: { sourceRatePeriodId?: string; localDate: { gte: Date } };
      }) =>
        where.sourceRatePeriodId
          ? Number(where.sourceRatePeriodId === submitted.ratePeriodId)
          : Number(
              submitted.assignmentFrom !== "" &&
                where.localDate.gte <= day(submitted.assignmentFrom),
            ),
    },
    auditLog: {
      create: async ({ data }: { data: (typeof tables.audit)[number] }) => {
        tables.audit.push(data);
      },
    },
  };
  const db = {
    $transaction: async <T>(work: (inner: typeof tx) => Promise<T>) => {
      const saved = structuredClone(tables);
      try {
        return await work(tx);
      } catch (error) {
        Object.assign(tables, saved);
        throw error;
      }
    },
  };

  return { db: db as never, tables, project, member, submitted };
}

let store: ReturnType<typeof createDb>;

function add(
  table: "client" | "override" | "default",
  id: string,
  validFrom: string,
  validTo: string | null,
  hourlyRate: string,
  currencyCode = "EUR",
) {
  store.tables[table].push({
    id,
    owner: table === "default" ? "member" : "assignment",
    validFrom: day(validFrom),
    validTo: validTo ? day(validTo) : null,
    hourlyRate,
    currencyCode,
    note: null,
  });
}

function change(input: Partial<ChangePayInput>) {
  return changePay(
    {
      memberId: "member",
      projectAssignmentId: "assignment",
      internal: null,
      client: null,
      ...input,
    },
    { actorMemberId: "admin" },
    { db: store.db, now: () => day("2026-12-23") },
  );
}

const rows = (table: "client" | "override" | "default") =>
  [...store.tables[table]]
    .sort((left, right) => left.validFrom.getTime() - right.validFrom.getTime())
    .map(
      (period) =>
        `${period.validFrom.toISOString().slice(0, 10)}..${period.validTo?.toISOString().slice(0, 10) ?? ""} ${Number(period.hourlyRate)} ${period.currencyCode}`,
    );

const rate = (validFrom: string, hourlyRate: string, currencyCode = "EUR") => ({
  validFrom,
  hourlyRate,
  currencyCode,
});

beforeEach(() => {
  store = createDb();
});

describe("changePay", () => {
  it("saves both rates, each from its own day", async () => {
    add("override", "o1", "2026-01-01", null, "30.00");
    add("client", "c1", "2026-01-01", null, "50.00");

    await change({ internal: rate("2027-02-01", "35"), client: rate("2027-03-01", "58") });

    expect(rows("override")).toEqual(["2026-01-01..2027-02-01 30 EUR", "2027-02-01.. 35 EUR"]);
    expect(rows("client")).toEqual(["2026-01-01..2027-03-01 50 EUR", "2027-03-01.. 58 EUR"]);
    expect(store.tables.audit.map((row) => row.action)).toContain("client_rate.created");
  });

  it("saves neither when one of them is refused", async () => {
    add("client", "c1", "2026-01-01", null, "50.00");

    await expect(
      change({ internal: rate("2027-02-01", "35"), client: rate("2027-02-01", "50.0") }),
    ).rejects.toMatchObject({ code: "client_unchanged" });

    expect(rows("override")).toEqual([]);
    expect(store.tables.audit).toEqual([]);
  });

  it("never writes the client rate into the contractor's own rates", async () => {
    add("override", "o1", "2026-01-01", null, "30.00");

    await change({ client: rate("2027-02-01", "7777.77") });

    expect(rows("override")).toEqual(["2026-01-01.. 30 EUR"]);
    expect(rows("default")).toEqual([]);
  });

  it("starts a project rate when the default rate applied until now", async () => {
    add("default", "d1", "2026-01-01", null, "30.00");

    await change({ internal: rate("2027-02-01", "35") });

    expect(rows("override")).toEqual(["2027-02-01.. 35 EUR"]);
    expect(rows("default")).toEqual(["2026-01-01.. 30 EUR"]);
  });

  it("changes the default rate and keeps the change planned after it", async () => {
    add("default", "d1", "2026-01-01", "2027-06-01", "30.00");
    add("default", "d2", "2027-06-01", null, "40.00");

    await change({ projectAssignmentId: null, internal: rate("2027-02-01", "35") });

    expect(rows("default")).toEqual([
      "2026-01-01..2027-02-01 30 EUR",
      "2027-02-01..2027-06-01 35 EUR",
      "2027-06-01.. 40 EUR",
    ]);
  });

  it("refuses to change work that is already in a submitted timesheet", async () => {
    add("override", "o1", "2026-01-01", null, "30.00");
    store.submitted.ratePeriodId = "o1";
    await expect(change({ internal: rate("2026-11-01", "35") })).rejects.toMatchObject({
      code: "submitted_month",
    });
  });

  it("refuses a first project rate over a submitted month, where the default rate applied", async () => {
    store.submitted.assignmentFrom = "2026-11-30";
    await expect(change({ internal: rate("2026-11-01", "35") })).rejects.toMatchObject({
      code: "submitted_month",
    });
    await change({ internal: rate("2026-12-01", "35") });
    expect(rows("override")).toEqual(["2026-12-01.. 35 EUR"]);
  });

  it("holds a new currency to the first of a month for the internal rate only", async () => {
    add("override", "o1", "2026-01-01", null, "30.00");
    await expect(change({ internal: rate("2027-02-10", "12000", "HUF") })).rejects.toMatchObject({
      code: "currency_month_start",
    });

    add("client", "c1", "2026-01-01", null, "50.00");
    await change({ client: rate("2027-02-10", "20000", "HUF") });
    expect(rows("client")).toEqual(["2026-01-01..2027-02-10 50 EUR", "2027-02-10.. 20000 HUF"]);
  });

  it("refuses what makes no sense", async () => {
    const client = rate("2027-02-01", "50");
    await expect(change({})).rejects.toMatchObject({ code: "nothing_to_change" });
    await expect(change({ projectAssignmentId: null, client })).rejects.toMatchObject({
      code: "scope_mismatch",
    });
    await expect(change({ projectAssignmentId: "someone-else", client })).rejects.toMatchObject({
      code: "scope_mismatch",
    });
    await expect(change({ projectAssignmentId: "gone", client })).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(change({ client: rate("2027-02-01", "0") })).rejects.toMatchObject({
      code: "invalid_amount",
    });
    await expect(change({ client: rate("2027-02-30", "50") })).rejects.toMatchObject({
      code: "invalid_date",
    });

    store.project.isInternal = true;
    await expect(change({ client })).rejects.toMatchObject({ code: "internal_project" });
  });

  it("corrects a client rate entered for the same day and records what it was", async () => {
    add("client", "c1", "2026-01-01", null, "50.00");

    await change({ client: rate("2026-01-01", "55") });

    expect(rows("client")).toEqual(["2026-01-01.. 55 EUR"]);
    expect(store.tables.audit).toMatchObject([
      {
        action: "client_rate.updated",
        before: { hourlyRate: "50.00" },
        after: { hourlyRate: "55.00" },
      },
    ]);
  });
});

describe("after someone or their project is archived", () => {
  it("still takes a client rate, and no internal one", async () => {
    store.project.deletedAt = day("2026-12-20");
    store.member.deletedAt = day("2026-12-20");

    await change({ client: rate("2026-12-01", "50") });
    expect(rows("client")).toEqual(["2026-12-01.. 50 EUR"]);
    await expect(change({ internal: rate("2027-01-01", "35") })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("refuses an anonymized member", async () => {
    store.member.anonymizedAt = day("2026-12-20");
    await expect(change({ client: rate("2026-12-01", "50") })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  const context = (
    archived: { member?: boolean; project?: boolean },
    assignmentId: string | undefined,
  ) =>
    getPayChangeContext(
      { memberId: "member", today: "2026-12-23", assignmentId },
      {
        db: {
          member: {
            findUnique: async () => ({
              ...store.member,
              deletedAt: archived.member ? day("2026-12-20") : null,
              defaultRatePeriods: [],
              projectAssignments: [
                {
                  id: "assignment",
                  projectId: "project",
                  active: false,
                  validFrom: day("2026-01-01"),
                  validTo: day("2026-12-19"),
                  project: {
                    name: "Project",
                    isInternal: false,
                    billingType: "HOURLY",
                    status: archived.project ? "ARCHIVED" : "ACTIVE",
                    deletedAt: archived.project ? day("2026-12-20") : null,
                  },
                  overrideRates: [],
                  clientRates: [],
                },
              ],
            }),
          },
        } as never,
      },
    );

  it("opens for the project it was asked for, with the client rate only", async () => {
    expect(await context({ member: true }, "assignment")).toMatchObject({
      memberArchived: true,
      projects: [{ assignmentId: "assignment", archived: true }],
    });
    expect(await context({ project: true }, "assignment")).toMatchObject({
      memberArchived: false,
      projects: [{ assignmentId: "assignment", archived: true }],
    });
  });

  it("has nothing to offer an archived member without a project", async () => {
    await expect(context({ member: true }, undefined)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("removeClientRatePeriod", () => {
  it("lets the rate before it run on", async () => {
    add("client", "c1", "2026-01-01", "2027-02-01", "50.00");
    add("client", "c2", "2027-02-01", "2027-06-01", "55.00");
    add("client", "c3", "2027-06-01", null, "60.00");

    await removeClientRatePeriod("c2", { actorMemberId: "admin" }, { db: store.db });

    expect(rows("client")).toEqual(["2026-01-01..2027-06-01 50 EUR", "2027-06-01.. 60 EUR"]);
    expect(store.tables.audit).toMatchObject([{ action: "client_rate.deleted" }]);
  });

  it("reports a period that is already gone", async () => {
    await expect(
      removeClientRatePeriod("gone", { actorMemberId: "admin" }, { db: store.db }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
