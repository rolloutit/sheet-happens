import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

import nodemailer, { type Transporter } from "nodemailer";

export type EmailDeliveryMode = "console" | "file" | "smtp";

export type EmailAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
};

export type EmailMessage = {
  to: string | string[];
  cc?: string[];
  subject: string;
  text: string;
  html?: string;
  /** Where a reply goes instead of the sender, e.g. the support address on the week summary. */
  replyTo?: string;
  attachments?: EmailAttachment[];
};

export type EmailSendResult = {
  /** The `Message-ID` the SMTP server accepted; `null` for console and file delivery. */
  messageId: string | null;
};

export type Mailer = {
  send(message: EmailMessage): Promise<EmailSendResult>;
};

/**
 * What the console and file mailers record of an attachment: never the bytes, which would put a
 * health-data spreadsheet into a log or a plaintext outbox.
 */
function describeAttachments(attachments: EmailAttachment[] | undefined) {
  return attachments?.map(({ filename, contentType, content }) => ({
    filename,
    contentType,
    byteSize: content.byteLength,
  }));
}

function recipientList(to: string | string[]) {
  return Array.isArray(to) ? to.join(", ") : to;
}

export function getEmailDeliveryMode(value = process.env.AUTH_EMAIL_DELIVERY_MODE) {
  if (value === "smtp") {
    return value;
  }

  // `file` exists so an automated test can read a magic link, invitation or reset link that would
  // otherwise only ever reach a developer's terminal. It writes plaintext links to disk, so it is
  // refused outside development rather than trusted to be configured correctly.
  if (value === "file" && process.env.NODE_ENV !== "production") {
    return value;
  }

  return "console";
}

/** Outbox path for `AUTH_EMAIL_DELIVERY_MODE=file`, one JSON object per line. */
export function getEmailOutboxPath() {
  return process.env.AUTH_EMAIL_FILE ?? ".mail/outbox.jsonl";
}

function getEmailFrom() {
  return process.env.AUTH_EMAIL_FROM ?? "Sheet Happens <auth@sheethappens.local>";
}

function createConsoleMailer(): Mailer {
  return {
    async send(message) {
      console.info(
        [
          `[email] To: ${recipientList(message.to)}`,
          message.cc?.length ? `[email] Cc: ${message.cc.join(", ")}` : "",
          `[email] Subject: ${message.subject}`,
          message.replyTo ? `[email] Reply-To: ${message.replyTo}` : "",
          ...(describeAttachments(message.attachments) ?? []).map(
            (attachment) =>
              `[email] Attachment: ${attachment.filename} (${attachment.contentType}, ${attachment.byteSize} bytes)`,
          ),
          message.text,
          message.html ? `[email] HTML: ${message.html}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
      return { messageId: null };
    },
  };
}

function createFileMailer(): Mailer {
  const outbox = getEmailOutboxPath();

  return {
    async send(message) {
      await mkdir(path.dirname(outbox), { recursive: true });
      const { attachments, ...rest } = message;
      await appendFile(
        outbox,
        `${JSON.stringify({
          sentAt: new Date().toISOString(),
          ...rest,
          ...(attachments ? { attachments: describeAttachments(attachments) } : {}),
        })}\n`,
        "utf8",
      );
      return { messageId: null };
    },
  };
}

/** Bounds every SMTP step: a send runs inside a server action, which must not hang. */
const SMTP_TIMEOUTS = {
  connectionTimeout: 15_000,
  greetingTimeout: 15_000,
  socketTimeout: 30_000,
};

function createSmtpMailer(): Mailer {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT ?? 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  const secure = process.env.SMTP_SECURE === "true";

  if (!host) {
    throw new Error("SMTP_HOST is required when AUTH_EMAIL_DELIVERY_MODE=smtp.");
  }

  return createTransportMailer(
    nodemailer.createTransport({
      host,
      port,
      secure,
      auth: user && pass ? { user, pass } : undefined,
      ...SMTP_TIMEOUTS,
    }),
  );
}

/** A mailer over any nodemailer transport; tests pass a JSON or stream transport. */
export function createTransportMailer(transporter: Transporter): Mailer {
  return {
    async send(message) {
      const info = await transporter.sendMail({
        from: getEmailFrom(),
        to: message.to,
        ...(message.cc?.length ? { cc: message.cc } : {}),
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map(({ filename, contentType, content }) => ({
                filename,
                contentType,
                content,
              })),
            }
          : {}),
      });
      return { messageId: typeof info.messageId === "string" ? info.messageId : null };
    },
  };
}

export function createMailer(mode = getEmailDeliveryMode()): Mailer {
  if (mode === "smtp") {
    return createSmtpMailer();
  }

  if (mode === "file") {
    return createFileMailer();
  }

  return createConsoleMailer();
}

export const mailer = createMailer();
