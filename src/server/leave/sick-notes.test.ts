import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  leave: { findMany: vi.fn() },
  sickNoteExport: {
    findMany: vi.fn(async (): Promise<unknown[]> => []),
    findUnique: vi.fn(async (): Promise<unknown> => null),
    create: vi.fn(async () => ({ id: "export-1" })),
    update: vi.fn(async () => ({})),
  },
  payrollSettings: { findUnique: vi.fn(async () => null) },
  auditLog: {
    create: vi.fn<(input: { data: { action: string } }) => Promise<object>>(async () => ({})),
  },
}));

vi.mock("@/src/server/db/client", () => ({ prisma: db }));

const {
  buildSickNoteZip,
  draftSickNoteEmail,
  getSickNoteMonth,
  sendSickNotesToAccountant,
  sickNoteFilenames,
  sickNoteNotesHash,
  sickNoteOverviewMonths,
  sickNoteSendBlockers,
} = await import("./sick-notes");
const { payrollSettingsDefaults } = await import("@/src/server/attendance/payroll-settings");

function leave(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    memberId: `member-${id}`,
    startDate: new Date("2026-12-07T00:00:00.000Z"),
    endDate: new Date("2026-12-11T00:00:00.000Z"),
    member: { firstName: "Anna", lastName: "Kovács" },
    attachmentDocument: {
      id: `document-${id}`,
      originalFilename: "igazolas.PDF",
      byteSize: BigInt(1000),
      contentType: "application/pdf",
      storageBucket: "leave",
      storageKey: `sick-notes/${id}`,
      status: "AVAILABLE",
      deletedAt: null,
    },
    ...overrides,
  };
}

const storage = {
  getObject: vi.fn(async ({ key }: { key: string }) => ({
    bucket: "leave",
    key,
    body: Buffer.from(`%PDF-1.7 ${key}`),
    contentType: "application/pdf",
    byteSize: 20,
  })),
};

beforeEach(() => {
  db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
  db.leave.findMany.mockReset();
  db.leave.findMany.mockResolvedValue([
    leave("a"),
    leave("b", {
      member: { firstName: "Tamás", lastName: "Kónya" },
      startDate: new Date("2026-11-28T00:00:00.000Z"),
      attachmentDocument: null,
    }),
  ]);
  db.sickNoteExport.findMany.mockReset();
  db.sickNoteExport.findMany.mockResolvedValue([]);
  db.sickNoteExport.findUnique.mockReset();
  db.sickNoteExport.findUnique.mockResolvedValue(null);
  db.sickNoteExport.create.mockClear();
  db.sickNoteExport.update.mockClear();
  db.auditLog.create.mockClear();
  db.payrollSettings.findUnique.mockResolvedValue(null);
});

describe("getSickNoteMonth", () => {
  it("counts the month's sick leaves with and without a note, earliest first", async () => {
    const month = await getSickNoteMonth(2026, 12);

    expect(month.rows.map((row) => row.memberName)).toEqual(["Kónya Tamás", "Kovács Anna"]);
    expect(month).toMatchObject({
      monthValue: "2026-12",
      missingCount: 1,
      withNoteCount: 1,
      unsentCount: 1,
      totalBytes: 1000,
      notesHash: sickNoteNotesHash(["document-a"]),
    });
    // Every sick leave that touches December, the one that began in November included.
    expect(db.leave.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          type: "SICK",
          deletedAt: null,
          startDate: { lte: new Date("2026-12-31T00:00:00.000Z") },
          endDate: { gte: new Date("2026-12-01T00:00:00.000Z") },
          member: { anonymizedAt: null },
        },
      }),
    );
  });

  it("treats a note as sent once a successful send of the month carried it", async () => {
    db.sickNoteExport.findMany.mockResolvedValue([
      {
        id: "export-1",
        status: "SENT",
        documentIds: ["document-a"],
        error: null,
        createdAt: new Date("2027-01-02T09:00:00.000Z"),
        finishedAt: new Date("2027-01-02T09:00:05.000Z"),
        sentBy: { displayName: "Kitti" },
      },
    ]);

    const month = await getSickNoteMonth(2026, 12);
    expect(month.unsentCount).toBe(0);
    expect(month.lastExport).toMatchObject({ status: "SENT", noteCount: 1, sentByName: "Kitti" });
  });
});

describe("helpers", () => {
  it("leads with last month, January reaching back to December", () => {
    expect(sickNoteOverviewMonths("2027-01-04")).toEqual([
      { year: 2026, month: 12 },
      { year: 2027, month: 1 },
    ]);
  });

  it("names notes after the person and the dates, ASCII only, without collisions", () => {
    const note = {
      firstName: "Tamás",
      lastName: "Kónya",
      startDate: "2026-12-07",
      endDate: "2026-12-11",
      originalFilename: "IMG_2041.JPEG",
      contentType: "image/jpeg",
    };
    expect(sickNoteFilenames([note, note])).toEqual([
      "Konya_Tamas_2026-12-07_2026-12-11.jpg",
      "Konya_Tamas_2026-12-07_2026-12-11-2.jpg",
    ]);
  });

  it("blocks a send that could not reach the accountant or carry the notes", () => {
    expect(
      sickNoteSendBlockers({
        settings: payrollSettingsDefaults,
        noteCount: 0,
        totalBytes: 30 * 1024 * 1024,
        deliveryMode: "console",
      }),
    ).toEqual(["placeholderRecipient", "deliveryUnavailable", "noNotes", "tooLarge"]);
  });

  it("drafts the email from the templates, listing the notes it carries", async () => {
    const month = await getSickNoteMonth(2026, 12);
    const draft = draftSickNoteEmail({ month, settings: payrollSettingsDefaults });
    expect(draft.subject).toBe("Orvosi igazolások 2026 december");
    expect(draft.body).toContain("(1 db):\n- Kovács Anna: 2026. dec. 7–11.");
    expect(draft.body).not.toContain("Kónya");
  });
});

describe("buildSickNoteZip", () => {
  it("zips the month's notes and audits the download", async () => {
    const zip = await buildSickNoteZip({
      year: 2026,
      month: 12,
      actorMemberId: "admin-1",
      storage: storage as never,
    });

    expect(zip.filename).toBe("orvosi-igazolasok-2026-12.zip");
    expect(zip.content.includes(Buffer.from("Kovacs_Anna_2026-12-07_2026-12-11.pdf"))).toBe(true);
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "leave.sick_notes_downloaded",
        targetId: "2026-12",
        after: { year: 2026, month: 12, documentIds: ["document-a"] },
      }),
    });
  });
});

describe("sendSickNotesToAccountant", () => {
  const mailer = { send: vi.fn(async () => ({ messageId: "<m1@x>" })) };
  const send = (overrides: Record<string, unknown> = {}) =>
    sendSickNotesToAccountant({
      year: 2026,
      month: 12,
      expectedHash: sickNoteNotesHash(["document-a"]),
      idempotencyKey: "key-1",
      subject: "Orvosi igazolások",
      body: "Sziasztok!",
      actor: { memberId: "admin-1", email: "kitti@rolloutit.net" },
      deps: { mailer, storage: storage as never, deliveryMode: "smtp" },
      ...overrides,
    });

  beforeEach(() => {
    mailer.send.mockClear();
    db.payrollSettings.findUnique.mockResolvedValue({
      ...payrollSettingsDefaults,
      accountantEmails: ["konyvelo@firm.hu"],
    } as never);
  });

  it("sends each note as its own attachment to the configured accountant", async () => {
    await expect(send()).resolves.toEqual({
      exportId: "export-1",
      status: "SENT",
      duplicate: false,
    });

    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ["konyvelo@firm.hu"],
        cc: ["office@rolloutit.net"],
        replyTo: "kitti@rolloutit.net",
        attachments: [
          expect.objectContaining({
            filename: "Kovacs_Anna_2026-12-07_2026-12-11.pdf",
            contentType: "application/pdf",
          }),
        ],
      }),
    );
    expect(db.sickNoteExport.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ documentIds: ["document-a"], attachmentMode: "files" }),
      }),
    );
    expect(db.auditLog.create.mock.calls.map(([call]) => call.data.action)).toEqual([
      "sick_note_export.send_started",
      "sick_note_export.sent",
    ]);
  });

  it("sends one zip when the settings say so", async () => {
    db.payrollSettings.findUnique.mockResolvedValue({
      ...payrollSettingsDefaults,
      accountantEmails: ["konyvelo@firm.hu"],
      sickNoteAttachmentMode: "zip",
    } as never);

    await send();
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [
          expect.objectContaining({
            filename: "orvosi-igazolasok-2026-12.zip",
            contentType: "application/zip",
          }),
        ],
      }),
    );
  });

  it("refuses a month that changed since the dialog opened", async () => {
    await expect(send({ expectedHash: sickNoteNotesHash([]) })).rejects.toMatchObject({
      code: "STALE",
    });
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it("refuses while the accountant is still a placeholder", async () => {
    db.payrollSettings.findUnique.mockResolvedValue(null);
    await expect(send()).rejects.toMatchObject({
      code: "BLOCKED",
      blockers: ["placeholderRecipient"],
    });
  });

  it("returns the earlier attempt for a repeated request instead of sending again", async () => {
    db.sickNoteExport.findUnique.mockResolvedValue({ id: "export-0", status: "SENT" });
    await expect(send()).resolves.toEqual({
      exportId: "export-0",
      status: "SENT",
      duplicate: true,
    });
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it("records a failed delivery", async () => {
    mailer.send.mockRejectedValueOnce(new Error("SMTP down"));
    await expect(send()).resolves.toMatchObject({ status: "FAILED" });
    expect(db.sickNoteExport.update).toHaveBeenCalledWith({
      where: { id: "export-1" },
      data: expect.objectContaining({ status: "FAILED", error: "SMTP down" }),
    });
  });
});
