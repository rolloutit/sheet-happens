import type { CallToolResult } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DeclarationError } from "@/src/server/time-tracking/declarations";
import { ReportLinePersistenceError } from "@/src/server/reports/report-line-persistence";
import { TimesheetReviewError } from "@/src/server/timesheets/admin-review";

import type { McpActor } from "../../actor";
import type { McpTool } from "../../tool";

const calls = {
  audit: vi.fn(),
  getMemberTimeEntry: vi.fn(),
  saveMonthlyHourDeclaration: vi.fn(),
  saveAdminReportLineEdits: vi.fn(),
  approveTimesheetForAdmin: vi.fn(),
  getTimesheetReviewForAdmin: vi.fn(),
  listLeaveForAdmin: vi.fn(),
  listTimeEntriesAcrossMembers: vi.fn(),
  sumTimeEntries: vi.fn(),
};

vi.mock("@/src/server/db/client", () => ({
  prisma: { auditLog: { create: (args: unknown) => calls.audit(args) } },
}));

vi.mock("@/src/server/time-tracking", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMemberTimeEntry: (args: unknown) => calls.getMemberTimeEntry(args),
  saveMonthlyHourDeclaration: (args: unknown) => calls.saveMonthlyHourDeclaration(args),
  listTimeEntriesAcrossMembers: (args: unknown) => calls.listTimeEntriesAcrossMembers(args),
  sumTimeEntries: (args: unknown) => calls.sumTimeEntries(args),
}));

vi.mock("@/src/server/reports", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  saveAdminReportLineEdits: (args: unknown) => calls.saveAdminReportLineEdits(args),
}));

vi.mock("@/src/server/timesheets", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  approveTimesheetForAdmin: (args: unknown) => calls.approveTimesheetForAdmin(args),
  getTimesheetReviewForAdmin: (args: unknown) => calls.getTimesheetReviewForAdmin(args),
}));

vi.mock("@/src/server/leave", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listLeaveForAdmin: (args: unknown) => calls.listLeaveForAdmin(args),
}));

const { correctDeclaredHoursTool, correctEntryTool, deleteEntryTool } =
  await import("./corrections");
const { listEntriesTool } = await import("./hours");
const { listLeaveTool } = await import("./leave");
const { approveTimesheetTool } = await import("./timesheets");

const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const MEMBER_ID = "22222222-2222-4222-8222-222222222222";
const ENTRY_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const TIMESHEET_ID = "55555555-5555-4555-8555-555555555555";

const actor = {
  member: {
    id: ADMIN_ID,
    displayName: "Ada",
    role: "ADMIN",
    timezone: "Europe/Budapest",
    durationDisplayFormat: "DECIMAL_HOURS",
  },
  scopes: new Set(["admin:read", "admin:write"]),
  isAdmin: true,
  clientId: "https://claude.ai/x",
  requestMetadata: { channel: "MCP", clientId: "https://claude.ai/x" },
} as unknown as McpActor;

const ENTRY = {
  id: ENTRY_ID,
  date: "2026-11-04",
  projectId: PROJECT_ID,
  projectName: "Atlas",
  durationMinutes: 120,
  startTime: "09:00",
  endTime: "11:00",
  description: "Review",
  billable: true,
  source: "GRID",
  locked: false,
  updatedAt: "2026-11-04T10:00:00.000Z",
};

/** Validates both ways like the SDK does, so a handler that drifts from its schema fails here. */
async function call(tool: McpTool, args: Record<string, unknown>) {
  let result: CallToolResult | undefined;
  const server = {
    registerTool: (
      _name: string,
      config: {
        inputSchema: { parse: (v: unknown) => unknown };
        outputSchema: { parse: (v: unknown) => unknown };
      },
      handler: (args: unknown) => Promise<CallToolResult>,
    ) => {
      pending = handler(config.inputSchema.parse(args)).then((value) => {
        if (!value.isError) config.outputSchema.parse(value.structuredContent);
        result = value;
      });
    },
  };
  let pending: Promise<void> = Promise.resolve();

  tool.register(server as never, actor);
  await pending;

  return result!;
}

beforeEach(() => {
  for (const mock of Object.values(calls)) mock.mockReset();
});

describe("admin reads", () => {
  it("record who looked at what before returning it", async () => {
    calls.listTimeEntriesAcrossMembers.mockResolvedValue({
      range: { from: "2026-11-01", to: "2026-11-30" },
      entries: [{ ...ENTRY, memberId: MEMBER_ID, memberName: "Bob" }],
      totals: { minutes: 120, entryCount: 1 },
      nextCursor: null,
    });
    calls.sumTimeEntries.mockResolvedValue({ minutes: 600, entryCount: 5 });

    const result = await call(listEntriesTool, {
      from: "2026-11-01",
      to: "2026-11-30",
      memberIds: [MEMBER_ID],
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ rangeTotals: { minutes: 600 } });
    expect(calls.audit).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorMemberId: ADMIN_ID,
        action: "mcp.admin_read",
        channel: "MCP",
        clientId: "https://claude.ai/x",
        after: {
          tool: "admin_list_entries",
          arguments: expect.objectContaining({ memberIds: [MEMBER_ID] }),
        },
      }),
    });
  });

  it("return nothing when the read cannot be recorded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    calls.audit.mockRejectedValue(new Error("database down"));

    const result = await call(listEntriesTool, { from: "2026-11-01", to: "2026-11-30" });

    expect(result.structuredContent).toMatchObject({ code: "INTERNAL" });
    expect(calls.listTimeEntriesAcrossMembers).not.toHaveBeenCalled();
  });

  it("refuse an over-wide range", async () => {
    const result = await call(listEntriesTool, { from: "2026-01-01", to: "2026-12-31" });

    expect(result.structuredContent).toMatchObject({ code: "RANGE_TOO_LARGE" });
  });

  it("leave the note off sick leave and keep it on vacation", async () => {
    const row = {
      id: "leave-1",
      memberId: MEMBER_ID,
      memberName: "Bob",
      dayPart: "FULL_DAY",
      startDate: "2026-11-02",
      endDate: "2026-11-03",
      workdays: 2,
      note: "private",
      attachment: { filename: "igazolas.pdf" },
      hrProcessedAt: null,
    };
    calls.listLeaveForAdmin.mockResolvedValue({
      rows: [
        { ...row, kind: "sick" },
        { ...row, id: "leave-2", kind: "vacation", note: "beach" },
      ],
      page: 1,
      totalPages: 1,
      totalItems: 2,
    });

    const result = await call(listLeaveTool, {});

    expect(result.structuredContent).toMatchObject({
      leave: [{ note: null }, { note: "beach" }],
    });
    expect(JSON.stringify(result)).not.toMatch(/private|igazolas/);
  });
});

describe("admin corrections", () => {
  it("correct an entry with the reason and the agent's provenance", async () => {
    calls.getMemberTimeEntry
      .mockResolvedValueOnce(ENTRY)
      .mockResolvedValueOnce({ ...ENTRY, durationMinutes: 90, startTime: null, endTime: null });

    const result = await call(correctEntryTool, {
      memberId: MEMBER_ID,
      entryId: ENTRY_ID,
      durationMinutes: 90,
      reason: "Lunch was counted",
    });

    expect(calls.saveAdminReportLineEdits).toHaveBeenCalledWith({
      edits: [{ id: ENTRY_ID, durationMinutes: 90 }],
      reason: "Lunch was counted",
      actorMemberId: ADMIN_ID,
      requestMetadata: actor.requestMetadata,
    });
    expect(result.structuredContent).toMatchObject({
      before: { durationMinutes: 120 },
      after: { durationMinutes: 90 },
    });
  });

  it("correct the billable flag alone", async () => {
    calls.getMemberTimeEntry
      .mockResolvedValueOnce({ ...ENTRY, locked: true })
      .mockResolvedValueOnce({ ...ENTRY, locked: true, billable: false });

    const result = await call(correctEntryTool, {
      memberId: MEMBER_ID,
      entryId: ENTRY_ID,
      billable: false,
      reason: "Fixing our own bug",
    });

    expect(calls.saveAdminReportLineEdits).toHaveBeenCalledWith(
      expect.objectContaining({ edits: [{ id: ENTRY_ID, billable: false }] }),
    );
    expect(result.structuredContent).toMatchObject({
      before: { billable: true },
      after: { billable: false },
    });
  });

  it.each([
    ["correct", correctEntryTool, { durationMinutes: 90 }],
    ["delete", deleteEntryTool, {}],
  ])("never %s a declared month's entry", async (_verb, tool, extra) => {
    calls.getMemberTimeEntry.mockResolvedValue({ ...ENTRY, source: "DECLARED" });

    const result = await call(tool, {
      memberId: MEMBER_ID,
      entryId: ENTRY_ID,
      reason: "Wrong month",
      ...extra,
    });

    expect(result.structuredContent).toMatchObject({ code: "ENTRY_IS_DECLARED" });
    expect(calls.saveAdminReportLineEdits).not.toHaveBeenCalled();
  });

  it("need a reason", async () => {
    await expect(
      call(deleteEntryTool, { memberId: MEMBER_ID, entryId: ENTRY_ID, reason: "  " }),
    ).rejects.toThrow();
    expect(calls.saveAdminReportLineEdits).not.toHaveBeenCalled();
  });

  it("report a locked entry by code", async () => {
    calls.getMemberTimeEntry.mockResolvedValue(ENTRY);
    calls.saveAdminReportLineEdits.mockRejectedValue(
      new ReportLinePersistenceError("ENTRY_LOCKED", "locked"),
    );

    const result = await call(deleteEntryTool, {
      memberId: MEMBER_ID,
      entryId: ENTRY_ID,
      reason: "Duplicate",
    });

    expect(result.structuredContent).toMatchObject({ code: "ENTRY_LOCKED" });
  });

  it("refuse the admin's own declared hours, whose reason would be lost", async () => {
    const args = {
      projectId: PROJECT_ID,
      month: "2026-11",
      minutes: 600,
      note: "Support",
      reason: "Typo",
    };
    const own = await call(correctDeclaredHoursTool, { ...args, memberId: ADMIN_ID });

    expect(own.structuredContent).toMatchObject({ code: "VALIDATION" });
    expect(calls.saveMonthlyHourDeclaration).not.toHaveBeenCalled();

    calls.saveMonthlyHourDeclaration.mockRejectedValue(
      new DeclarationError("TRACKED_ENTRIES_EXIST", "This month already has tracked entries."),
    );
    const other = await call(correctDeclaredHoursTool, { ...args, memberId: MEMBER_ID });

    expect(other.structuredContent).toMatchObject({ code: "INVALID_STATE" });
  });
});

describe("admin decisions", () => {
  it("answer a timesheet that is not waiting with INVALID_STATE", async () => {
    calls.approveTimesheetForAdmin.mockRejectedValue(
      new TimesheetReviewError("Only submitted timesheets can be approved."),
    );

    const result = await call(approveTimesheetTool, { timesheetId: TIMESHEET_ID });

    expect(result.structuredContent).toMatchObject({
      code: "INVALID_STATE",
      message: "Only submitted timesheets can be approved.",
    });
  });

  it("answer an unknown timesheet with NOT_FOUND", async () => {
    calls.approveTimesheetForAdmin.mockRejectedValue(
      new TimesheetReviewError("Timesheet not found."),
    );

    const result = await call(approveTimesheetTool, { timesheetId: TIMESHEET_ID });

    expect(result.structuredContent).toMatchObject({ code: "NOT_FOUND" });
  });
});
