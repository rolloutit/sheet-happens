import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildAttendanceMonth, hashAttendanceMonth } from "./attendance-month";

const db = {
  attendanceExport: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  document: { create: vi.fn() },
  attendanceMonthSnapshot: { upsert: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(db)),
};
const settings = {
  employerName: "Runios IT Kft.",
  workplace: "Remote / Székesfehérvár",
  accountantEmails: ["konyvelo@firm.hu"],
  ccEmails: ["office@rolloutit.net"],
  language: "hu" as const,
  subjectTemplate: "Munkaidőnapló {year} {months}",
  bodyTemplate: "Sziasztok!",
};
const loadAttendanceMonths = vi.fn();

vi.mock("@/src/server/db/client", () => ({ prisma: db }));
vi.mock("./payroll-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./payroll-settings")>()),
  getPayrollSettings: vi.fn(async () => settings),
}));
vi.mock("./attendance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./attendance")>()),
  loadAttendanceMonths: (...args: unknown[]) => loadAttendanceMonths(...args),
}));
vi.mock("./attendance-labels", () => ({
  getAttendanceXlsxLabels: vi.fn(async () => ({ locale: "hu" })),
}));
vi.mock("./attendance-xlsx", () => ({
  attendanceFilename: () => "munkaido-nyilvantartas-2027-01.xlsx",
  writeAttendanceWorkbook: vi.fn(async () => Buffer.from("PK workbook")),
}));

const {
  AttendanceSendError,
  combinedAttendanceHash,
  listAttendanceExports,
  sendAttendanceToAccountant,
} = await import("./attendance-send");

const january = buildAttendanceMonth({
  year: 2027,
  month: 1,
  members: [{ id: "m1", firstName: "Kitti", lastName: "Szabó" }],
  schedules: new Map([["m1", [{ preset: "FULL_40", validFrom: "2020-01-01", validTo: null }]]]),
  holidays: new Set(["2027-01-01"]),
  leaves: [],
});
const liveHash = combinedAttendanceHash([hashAttendanceMonth(january)]);

const storage = {
  putObject: vi.fn(async ({ key }: { key: string }) => ({ bucket: "bucket", key })),
  deleteObject: vi.fn(async () => undefined),
  getObject: vi.fn(),
  getSignedReadUrl: vi.fn(),
};
const mailer = { send: vi.fn(async () => ({ messageId: "<abc@mail>" })) };

function send(overrides: Partial<Parameters<typeof sendAttendanceToAccountant>[0]> = {}) {
  return sendAttendanceToAccountant({
    year: 2027,
    months: [1],
    expectedHash: liveHash,
    idempotencyKey: "key-1",
    subject: "Munkaidőnapló 2027 január",
    body: "Sziasztok!\nKüldöm.",
    actor: { memberId: "admin-1", email: "admin@rolloutit.net" },
    deps: { mailer, storage, deliveryMode: "smtp" },
    ...overrides,
  });
}

describe("sendAttendanceToAccountant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settings.accountantEmails = ["konyvelo@firm.hu"];
    loadAttendanceMonths.mockResolvedValue({
      year: 2027,
      months: [january],
      missingHolidayYears: [],
    });
    db.attendanceExport.findUnique.mockResolvedValue(null);
    db.document.create.mockResolvedValue({ id: "doc-1" });
    db.attendanceExport.create.mockResolvedValue({ id: "export-1" });
    db.attendanceExport.update.mockResolvedValue({ documentId: "doc-1" });
  });

  it("sends the workbook to the configured addresses and moves the months forward", async () => {
    await expect(send()).resolves.toEqual({
      exportId: "export-1",
      status: "SENT",
      duplicate: false,
    });

    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["konyvelo@firm.hu"],
        cc: ["office@rolloutit.net"],
        replyTo: "admin@rolloutit.net",
        subject: "Munkaidőnapló 2027 január",
        text: "Sziasztok!\nKüldöm.",
        html: "<div>Sziasztok!<br>\nKüldöm.</div>",
        attachments: [expect.objectContaining({ filename: "munkaido-nyilvantartas-2027-01.xlsx" })],
      }),
    );
    expect(db.document.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ type: "ATTENDANCE_EXPORT" }) }),
    );
    expect(db.attendanceExport.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENT", messageId: "<abc@mail>" }),
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledTimes(2);
    expect(db.auditLog.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        action: "attendance_export.send_started",
        targetType: "attendance_export",
        targetId: "export-1",
      }),
    });
    expect(db.auditLog.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        action: "attendance_export.sent",
        targetType: "attendance_export",
        targetId: "export-1",
      }),
    });
    expect(db.attendanceMonthSnapshot.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { year_month: { year: 2027, month: 1 } } }),
    );
  });

  it("returns the earlier attempt for a repeated idempotency key without sending again", async () => {
    db.attendanceExport.findUnique.mockResolvedValue({ id: "export-0", status: "SENT" });

    await expect(send()).resolves.toEqual({
      exportId: "export-0",
      status: "SENT",
      duplicate: true,
    });
    expect(mailer.send).not.toHaveBeenCalled();
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it.each(["FAILED", "PENDING"] as const)(
    "reports an earlier %s attempt as what it was, not as sent",
    async (status) => {
      db.attendanceExport.findUnique.mockResolvedValue({ id: "export-0", status });

      await expect(send()).resolves.toEqual({ exportId: "export-0", status, duplicate: true });
      expect(mailer.send).not.toHaveBeenCalled();
      expect(storage.putObject).not.toHaveBeenCalled();
      expect(db.auditLog.create).not.toHaveBeenCalled();
    },
  );

  it("audits the attempt before the mail goes out", async () => {
    await send();

    const started = db.auditLog.create.mock.invocationCallOrder[0]!;
    expect(db.auditLog.create.mock.calls[0]![0]).toMatchObject({
      data: {
        action: "attendance_export.send_started",
        after: expect.objectContaining({ recipients: ["konyvelo@firm.hu"], documentId: "doc-1" }),
      },
    });
    expect(started).toBeLessThan(mailer.send.mock.invocationCallOrder[0]!);
  });

  it("keeps the delivered attempt in the audit log when recording the outcome fails", async () => {
    db.attendanceExport.update.mockRejectedValueOnce(new Error("connection lost"));

    await expect(send()).rejects.toThrow("connection lost");
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "attendance_export.send_started" }),
    });
    // Not FAILED: the mail may well have arrived.
    expect(db.attendanceExport.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
  });

  it("records the send even when the months cannot be marked as seen", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.attendanceMonthSnapshot.upsert.mockRejectedValueOnce(new Error("deadlock detected"));

    await expect(send()).resolves.toEqual({
      exportId: "export-1",
      status: "SENT",
      duplicate: false,
    });
    expect(db.attendanceExport.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT" }) }),
    );
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "attendance_export.sent" }),
    });
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("refuses a record that changed after the dialog was opened", async () => {
    await expect(send({ expectedHash: "stale" })).rejects.toMatchObject({ code: "STALE" });
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a placeholder recipient",
      () => (settings.accountantEmails = ["accountant@example.com"]),
      "placeholderRecipient",
    ],
    [
      "unknown holidays",
      () =>
        loadAttendanceMonths.mockResolvedValue({
          year: 2027,
          months: [january],
          missingHolidayYears: [2027],
        }),
      "holidaysUnavailable",
    ],
  ] as const)("is blocked by %s", async (_name, arrange, blocker) => {
    arrange();
    const attempt = send();
    await expect(attempt).rejects.toBeInstanceOf(AttendanceSendError);
    await expect(attempt).rejects.toMatchObject({ code: "BLOCKED", blockers: [blocker] });
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it("is blocked while mail only goes to the console", async () => {
    await expect(
      send({ deps: { mailer, storage, deliveryMode: "console" } }),
    ).rejects.toMatchObject({ blockers: ["deliveryUnavailable"] });
  });

  it("keeps the export as FAILED when the mail server refuses, and leaves the months unseen", async () => {
    mailer.send.mockRejectedValueOnce(new Error("550 mailbox unavailable"));

    await expect(send()).resolves.toMatchObject({ status: "FAILED" });
    expect(db.attendanceExport.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED", error: "550 mailbox unavailable" }),
      }),
    );
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "attendance_export.send_failed" }),
    });
    expect(db.attendanceMonthSnapshot.upsert).not.toHaveBeenCalled();
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it("refuses an empty subject or a multi-line one that is empty once flattened", async () => {
    await expect(send({ subject: " \r\n " })).rejects.toMatchObject({ code: "INVALID" });
  });

  it("flattens line breaks in an edited subject", async () => {
    await send({ subject: "Munkaidőnapló\r\nBcc: x@y.hu" });
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ subject: "Munkaidőnapló Bcc: x@y.hu" }),
    );
  });
});

describe("listAttendanceExports", () => {
  const now = new Date("2027-02-01T12:00:00.000Z");
  const row = (status: "PENDING" | "SENT" | "FAILED", minutesAgo: number) => ({
    id: `export-${status}-${minutesAgo}`,
    year: 2027,
    months: [1],
    recipients: ["konyvelo@firm.hu"],
    cc: [],
    subject: "Munkaidőnapló 2027 január",
    status,
    error: null,
    createdAt: new Date(now.getTime() - minutesAgo * 60_000),
    finishedAt: null,
    sentBy: { displayName: "Admin User" },
  });

  it("shows a send stuck in PENDING as unresolved, and a recent one as still sending", async () => {
    db.attendanceExport.findMany.mockResolvedValue([
      row("PENDING", 1),
      row("PENDING", 11),
      row("SENT", 60),
      row("FAILED", 60),
    ]);

    const rows = await listAttendanceExports(2027, 20, now);

    expect(rows.map((entry) => entry.status)).toEqual(["PENDING", "UNRESOLVED", "SENT", "FAILED"]);
    expect(rows[0]).toMatchObject({ sentByName: "Admin User" });
  });
});
