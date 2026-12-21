import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = {
  payrollSettings: { findUnique: vi.fn(), upsert: vi.fn() },
  auditLog: { create: vi.fn() },
};

vi.mock("@/src/server/db/client", () => ({
  prisma: {
    ...tx,
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  },
}));

const {
  getPayrollSettings,
  isPlaceholderEmail,
  normalizePayrollSettings,
  parseEmailList,
  payrollSettingsDefaults,
  PayrollSettingsError,
  updatePayrollSettings,
} = await import("./payroll-settings");

describe("payroll settings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("falls back to the defaults while nothing is saved", async () => {
    tx.payrollSettings.findUnique.mockResolvedValue(null);
    await expect(getPayrollSettings()).resolves.toEqual(payrollSettingsDefaults);
  });

  it("lower-cases, de-duplicates and trims addresses and templates", () => {
    expect(
      normalizePayrollSettings({
        ...payrollSettingsDefaults,
        employerName: "  Runios IT Kft. ",
        accountantEmails: ["Konyvelo@Firm.hu", "konyvelo@firm.hu", " "],
        ccEmails: [],
        subjectTemplate: " Munkaidőnapló {year} {months} ",
        bodyTemplate: "Sziasztok!\r\n\r\nÜdv",
      }),
    ).toMatchObject({
      employerName: "Runios IT Kft.",
      accountantEmails: ["konyvelo@firm.hu"],
      ccEmails: [],
      subjectTemplate: "Munkaidőnapló {year} {months}",
      bodyTemplate: "Sziasztok!\n\nÜdv",
    });
  });

  it.each([
    [{ accountantEmails: [] }, "accountantEmails", "REQUIRED"],
    [{ ccEmails: ["not-an-address"] }, "ccEmails", "INVALID_EMAIL"],
    [{ subjectTemplate: "Timesheet {month}" }, "subjectTemplate", "UNKNOWN_TOKEN"],
    [{ bodyTemplate: "   " }, "bodyTemplate", "REQUIRED"],
    [{ workplace: "x".repeat(201) }, "workplace", "TOO_LONG"],
    [{ language: "de" }, "language", "INVALID_LANGUAGE"],
    // The sick note email knows {count} and {list}; the attendance one does not.
    [{ subjectTemplate: "{count} files" }, "subjectTemplate", "UNKNOWN_TOKEN"],
    [{ sickNoteBodyTemplate: "{months}: {names}" }, "sickNoteBodyTemplate", "UNKNOWN_TOKEN"],
    [{ sickNoteSubjectTemplate: "" }, "sickNoteSubjectTemplate", "REQUIRED"],
    [{ sickNoteAttachmentMode: "rar" }, "sickNoteAttachmentMode", "INVALID_ATTACHMENT_MODE"],
  ] as const)("refuses %j", (change, field, code) => {
    const attempt = () =>
      normalizePayrollSettings({ ...payrollSettingsDefaults, ...change } as never);
    expect(attempt).toThrow(PayrollSettingsError);
    expect(attempt).toThrow(expect.objectContaining({ field, code }));
  });

  it("accepts the sick note variables in the sick note templates", () => {
    expect(
      normalizePayrollSettings({
        ...payrollSettingsDefaults,
        sickNoteSubjectTemplate: "Igazolások {months} ({count})",
        sickNoteBodyTemplate: "{list}",
        sickNoteAttachmentMode: "zip",
      }),
    ).toMatchObject({
      sickNoteSubjectTemplate: "Igazolások {months} ({count})",
      sickNoteBodyTemplate: "{list}",
      sickNoteAttachmentMode: "zip",
    });
  });

  it("splits a typed address list", () => {
    expect(parseEmailList("A@x.hu, b@x.hu;\nA@x.hu  c@x.hu")).toEqual([
      "a@x.hu",
      "b@x.hu",
      "c@x.hu",
    ]);
  });

  it("treats example.com as a placeholder", () => {
    expect(isPlaceholderEmail("accountant@example.com")).toBe(true);
    expect(isPlaceholderEmail("x@mail.example.com")).toBe(true);
    expect(isPlaceholderEmail("konyvelo@example.org")).toBe(false);
  });

  it("saves and audits only the fields that changed", async () => {
    tx.payrollSettings.findUnique.mockResolvedValue(null);

    await updatePayrollSettings({
      actorMemberId: "admin-1",
      value: { ...payrollSettingsDefaults, accountantEmails: ["konyvelo@firm.hu"] },
    });

    expect(tx.payrollSettings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "system" },
        update: expect.objectContaining({ accountantEmails: ["konyvelo@firm.hu"] }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "payroll_settings.updated",
        targetType: "payroll_settings",
        before: { accountantEmails: ["accountant@example.com"] },
        after: { accountantEmails: ["konyvelo@firm.hu"] },
      }),
    });
  });
});
