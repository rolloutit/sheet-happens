import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import nodemailer from "nodemailer";

import {
  createMailer,
  createTransportMailer,
  getEmailDeliveryMode,
  getEmailOutboxPath,
} from "./mailer";

const workbook = {
  filename: "munkaido-nyilvantartas-2027-01.xlsx",
  contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  content: Buffer.from("PK fake workbook"),
};

describe("mailer", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults unknown modes to console delivery", () => {
    expect(getEmailDeliveryMode(undefined)).toBe("console");
    expect(getEmailDeliveryMode("smtp")).toBe("smtp");
    expect(getEmailDeliveryMode("unknown")).toBe("console");
    expect(getEmailDeliveryMode("file")).toBe("file");
  });

  it("refuses file delivery in production, so plaintext links never reach a real deploy", () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(getEmailDeliveryMode("file")).toBe("console");
  });

  it("appends file emails to the outbox as one JSON object per line", async () => {
    const outbox = path.join(await mkdtemp(path.join(tmpdir(), "outbox-")), "outbox.jsonl");
    vi.stubEnv("AUTH_EMAIL_FILE", outbox);

    expect(getEmailOutboxPath()).toBe(outbox);

    const mailer = createMailer("file");
    await mailer.send({ to: "first@example.com", subject: "One", text: "1" });
    await mailer.send({ to: "second@example.com", subject: "Two", text: "2", html: "<p>2</p>" });

    const lines = (await readFile(outbox, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));

    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ to: "first@example.com", subject: "One" });
    expect(lines[1]).toMatchObject({ to: "second@example.com", html: "<p>2</p>" });
    expect(lines[0].sentAt).toEqual(expect.any(String));
  });

  it("logs console emails without throwing", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);

    await createMailer("console").send({
      to: "user@example.com",
      subject: "Subject",
      text: "Message",
    });

    expect(info).toHaveBeenCalledWith(expect.stringContaining("user@example.com"));
    info.mockRestore();
  });

  it("passes recipients, cc, reply-to and attachments to nodemailer and returns the message id", async () => {
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
    const sendMail = vi.spyOn(transport, "sendMail");
    const mailer = createTransportMailer(transport);

    const result = await mailer.send({
      to: ["one@example.org", "two@example.org"],
      cc: ["office@example.org"],
      replyTo: "admin@example.org",
      subject: "Munkaidőnapló 2027 január",
      text: "Sziasztok!",
      attachments: [workbook],
    });
    const raw = (await sendMail.mock.results[0]!.value) as { message: Buffer };

    expect(result.messageId).toMatch(/^<.+>$/);
    // The stream transport renders the real MIME message: both recipients, the cc and the file.
    const mime = raw.message.toString("utf8");
    expect(mime).toContain("To: one@example.org, two@example.org");
    expect(mime).toContain("Cc: office@example.org");
    expect(mime).toContain("Reply-To: admin@example.org");
    expect(mime).toContain("filename=munkaido-nyilvantartas-2027-01.xlsx");
  });

  it("writes attachment metadata to the file outbox, never the bytes", async () => {
    const outbox = path.join(await mkdtemp(path.join(tmpdir(), "outbox-")), "outbox.jsonl");
    vi.stubEnv("AUTH_EMAIL_FILE", outbox);

    const result = await createMailer("file").send({
      to: ["one@example.org"],
      cc: ["office@example.org"],
      subject: "With file",
      text: "x",
      attachments: [workbook],
    });

    const line = JSON.parse((await readFile(outbox, "utf8")).trim());
    expect(result).toEqual({ messageId: null });
    expect(line).toMatchObject({
      to: ["one@example.org"],
      cc: ["office@example.org"],
      attachments: [
        {
          filename: workbook.filename,
          contentType: workbook.contentType,
          byteSize: workbook.content.byteLength,
        },
      ],
    });
    expect(JSON.stringify(line)).not.toContain("fake workbook");
  });
});
