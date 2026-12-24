import { describe, expect, it, vi } from "vitest";

import type { ObjectStorage } from "@/src/server/storage";
import {
  runEmailCheck,
  runFileIndexCheck,
  runOcrCheck,
  runGoogleOAuthCheck,
  runLeaveSyncCheck,
  runNotificationDispatcherCheck,
  runObjectStorageCheck,
  runSystemChecks,
  runTypstCheck,
} from "./system-checks";

const checkedAt = "2026-07-30T00:00:00.000Z";
const now = new Date(checkedAt);

describe("leave sync check", () => {
  const slackEnv = { LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxb-1" };
  const storedChannel = vi.fn().mockResolvedValue({ id: "C1", name: "ooo" });

  it("warns while neither channel is configured, without touching the database", async () => {
    const leaveSyncs = { count: vi.fn() };
    const result = await runLeaveSyncCheck({ env: {}, checkedAt, leaveSyncs });

    expect(result).toMatchObject({ id: "leaveSync", status: "warning", code: "leaveSyncDisabled" });
    expect(leaveSyncs.count).not.toHaveBeenCalled();
  });

  it("fails a token that is not a bot token, without reading the stored channel", async () => {
    const leaveSlackChannel = vi.fn();
    const result = await runLeaveSyncCheck({
      env: { LEAVE_SYNC_SLACK_BOT_TOKEN: "xoxp-1" },
      checkedAt,
      leaveSyncs: { count: vi.fn() },
      leaveSlackChannel,
    });

    expect(result).toMatchObject({ status: "fail", code: "leaveSyncInvalidConfig" });
    expect(result.error).toContain("LEAVE_SYNC_SLACK_BOT_TOKEN");
    expect(leaveSlackChannel).not.toHaveBeenCalled();
  });

  it("warns while Slack is connected but no admin has chosen a channel", async () => {
    const result = await runLeaveSyncCheck({
      env: slackEnv,
      checkedAt,
      leaveSyncs: { count: vi.fn().mockResolvedValue(0) },
      leaveSlackChannel: vi.fn().mockResolvedValue(null),
    });

    expect(result).toMatchObject({ status: "warning", code: "leaveSyncNoSlackChannel" });
    expect(result.details).toContainEqual({ label: "slack", value: "noChannel" });
  });

  it("shows the chosen channel by name", async () => {
    const result = await runLeaveSyncCheck({
      env: slackEnv,
      checkedAt,
      leaveSyncs: { count: vi.fn().mockResolvedValue(0) },
      leaveSlackChannel: storedChannel,
    });

    expect(result.details).toContainEqual({ label: "slack", value: "enabled" });
    expect(result.details).toContainEqual({ label: "slackChannel", value: "#ooo" });
  });

  it("warns about syncs that gave up, and passes when there are none", async () => {
    const failing = await runLeaveSyncCheck({
      env: slackEnv,
      checkedAt,
      leaveSyncs: { count: vi.fn().mockResolvedValue(2) },
      leaveSlackChannel: storedChannel,
    });
    expect(failing).toMatchObject({ status: "warning", code: "leaveSyncFailures" });
    expect(failing.details).toContainEqual({ label: "failedSyncs", value: "2" });

    const passing = await runLeaveSyncCheck({
      env: slackEnv,
      checkedAt,
      leaveSyncs: { count: vi.fn().mockResolvedValue(0) },
      leaveSlackChannel: storedChannel,
    });
    expect(passing).toMatchObject({ status: "pass", code: "ok" });
  });
});

describe("system checks", () => {
  it("probes object storage with write, read, and delete", async () => {
    const storage = createMemoryStorage();

    const result = await runObjectStorageCheck({
      checkedAt,
      now,
      storage,
      env: {
        OBJECT_STORAGE_PROVIDER: "s3",
        S3_ENDPOINT: "https://storage.example.test",
        S3_REGION: "auto",
        S3_BUCKET: "sheet-happens-dev",
        S3_ACCESS_KEY_ID: "access-key",
        S3_SECRET_ACCESS_KEY: "secret-key",
      },
    });

    expect(result.status).toBe("pass");
    expect(result.code).toBe("ok");
    expect(storage.putObject).toHaveBeenCalledOnce();
    expect(storage.getObject).toHaveBeenCalledOnce();
    expect(storage.deleteObject).toHaveBeenCalledOnce();
  });

  it("fails object storage checks before probing when required env vars are missing", async () => {
    const storage = createMemoryStorage();

    const result = await runObjectStorageCheck({
      checkedAt,
      now,
      storage,
      env: {
        OBJECT_STORAGE_PROVIDER: "s3",
        S3_ENDPOINT: "https://storage.example.test",
      },
    });

    expect(result.status).toBe("fail");
    expect(result.code).toBe("missingEnv");
    expect(result.missingEnv).toEqual(["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]);
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it("redacts secret values from object storage probe errors", async () => {
    const storage = createMemoryStorage({
      putError: new Error("Rejected secret-key"),
    });

    const result = await runObjectStorageCheck({
      checkedAt,
      now,
      storage,
      env: {
        OBJECT_STORAGE_PROVIDER: "s3",
        S3_ENDPOINT: "https://storage.example.test",
        S3_REGION: "auto",
        S3_BUCKET: "sheet-happens-dev",
        S3_ACCESS_KEY_ID: "access-key",
        S3_SECRET_ACCESS_KEY: "secret-key",
      },
    });

    expect(result.status).toBe("fail");
    expect(result.code).toBe("storageProbeFailed");
    expect(result.error).toContain("[redacted]");
    expect(result.error).not.toContain("secret-key");
  });

  it("classifies console email mode as a deployment warning", async () => {
    const result = await runEmailCheck({
      checkedAt,
      now,
      env: {
        AUTH_EMAIL_DELIVERY_MODE: "console",
      },
    });

    expect(result.status).toBe("warning");
    expect(result.code).toBe("emailConsole");
  });

  it("fails partially configured Google OAuth", async () => {
    const result = await runGoogleOAuthCheck({
      checkedAt,
      now,
      env: {
        AUTH_GOOGLE_CLIENT_ID: "client-id",
        AUTH_GOOGLE_ALLOWED_DOMAINS: "example.com",
      },
    });

    expect(result.status).toBe("fail");
    expect(result.code).toBe("googlePartialConfig");
    expect(result.missingEnv).toEqual(["AUTH_GOOGLE_CLIENT_SECRET"]);
  });

  it("passes Typst checks when the probe renders a PDF", async () => {
    const typstRenderer = vi.fn(async () => Buffer.from("%PDF-1.7\n"));

    const result = await runTypstCheck({
      checkedAt,
      env: {},
      typstRenderer,
    });

    expect(result.status).toBe("pass");
    expect(result.code).toBe("ok");
    expect(typstRenderer).toHaveBeenCalledWith(
      {
        template: "system-check",
        filename: "system-check",
      },
      {
        typstBin: "typst",
        timeoutMs: 5_000,
      },
    );
  });

  it("fails Typst checks when the probe cannot render a PDF", async () => {
    const typstRenderer = vi.fn(async () => Buffer.from("not a pdf"));

    const result = await runTypstCheck({
      checkedAt,
      env: {
        TYPST_BIN: "/opt/bin/typst",
      },
      typstRenderer,
    });

    expect(result.status).toBe("fail");
    expect(result.code).toBe("typstProbeFailed");
    expect(result.error).toContain("Typst probe did not return a PDF file.");
  });

  it("passes when the notification dispatcher completed recently", async () => {
    const result = await runNotificationDispatcherCheck({
      checkedAt,
      now,
      notificationJobs: {
        findFirst: vi.fn().mockResolvedValue({
          status: "SUCCESS",
          startedAt: new Date("2026-07-29T23:59:30.000Z"),
          finishedAt: new Date("2026-07-29T23:59:32.000Z"),
          error: null,
        }),
      },
    });

    expect(result.status).toBe("pass");
  });

  it("warns before the notification dispatcher has run", async () => {
    const result = await runNotificationDispatcherCheck({
      checkedAt,
      now,
      notificationJobs: { findFirst: vi.fn().mockResolvedValue(null) },
    });

    expect(result.status).toBe("warning");
    expect(result.code).toBe("notificationDispatcherNeverRun");
  });

  it("warns when the in-service notification scheduler is stale", async () => {
    const result = await runNotificationDispatcherCheck({
      checkedAt,
      now,
      notificationJobs: {
        findFirst: vi.fn().mockResolvedValue({
          status: "SUCCESS",
          startedAt: new Date("2026-07-29T23:58:59.000Z"),
          finishedAt: new Date("2026-07-29T23:59:00.000Z"),
          error: null,
        }),
      },
    });

    expect(result.status).toBe("warning");
    expect(result.code).toBe("notificationDispatcherStale");
  });

  it("counts the files of the search, and warns about those it gave up on", async () => {
    const count = vi.fn().mockResolvedValueOnce(40).mockResolvedValueOnce(3);
    const documents = { count: count.mockResolvedValueOnce(2).mockResolvedValueOnce(0) };
    const ocrAvailable = async () => true;
    const result = await runFileIndexCheck({ checkedAt, now, documents, ocrAvailable });

    expect(result).toMatchObject({ id: "fileIndex", status: "pass", code: "ok" });
    expect(result.details).toEqual([
      { label: "searchableFiles", value: "40" },
      { label: "filesWithoutText", value: "3" },
      { label: "waitingFiles", value: "2" },
      { label: "unreadableFiles", value: "0" },
    ]);

    count.mockResolvedValue(1);
    expect(await runFileIndexCheck({ checkedAt, now, documents, ocrAvailable })).toMatchObject({
      status: "warning",
      code: "fileIndexFailures",
    });
  });

  it("warns when pictures cannot be read, and tells a missing program from a switched off one", async () => {
    const check = (available: boolean, env = {}) =>
      runOcrCheck({ env, checkedAt, ocrAvailable: async () => available });

    expect(await check(true)).toMatchObject({ id: "ocr", status: "pass", code: "ok" });
    expect(await check(false)).toMatchObject({ status: "warning", code: "ocrUnavailable" });
    expect(await check(false, { OCR_DISABLED: "true" })).toMatchObject({ code: "ocrDisabled" });
  });

  it("summarizes warnings without failing the whole system check", async () => {
    const storage = createMemoryStorage();
    const db = {
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ "?column?": 1 }]),
    };

    const summary = await runSystemChecks({
      now,
      db,
      notificationJobs: {
        findFirst: vi.fn().mockResolvedValue({
          status: "SUCCESS",
          startedAt: new Date("2026-07-29T23:59:30.000Z"),
          finishedAt: new Date("2026-07-29T23:59:32.000Z"),
          error: null,
        }),
      },
      documents: { count: vi.fn().mockResolvedValue(0) },
      storage,
      typstRenderer: vi.fn(async () => Buffer.from("%PDF-1.7\n")),
      ocrAvailable: async () => true,
      env: {
        DATABASE_URL: "postgresql://user:password@example.test/db",
        BETTER_AUTH_SECRET: "auth-secret",
        BETTER_AUTH_URL: "https://sheet.example.test",
        NEXT_PUBLIC_APP_URL: "https://sheet.example.test",
        NEXT_PUBLIC_BETTER_AUTH_URL: "https://sheet.example.test",
        AUTH_EMAIL_DELIVERY_MODE: "console",
        OBJECT_STORAGE_PROVIDER: "s3",
        S3_ENDPOINT: "https://storage.example.test",
        S3_REGION: "auto",
        S3_BUCKET: "sheet-happens-dev",
        S3_ACCESS_KEY_ID: "access-key",
        S3_SECRET_ACCESS_KEY: "secret-key",
      },
    });

    expect(summary.status).toBe("warning");
    expect(summary.checks).toHaveLength(10);
  });
});

function createMemoryStorage(options: { putError?: Error } = {}): ObjectStorage {
  const objects = new Map<string, Buffer>();

  return {
    putObject: vi.fn(async (input) => {
      if (options.putError) throw options.putError;
      objects.set(input.key, input.body);
      return {
        bucket: "sheet-happens-dev",
        key: input.key,
      };
    }),
    getObject: vi.fn(async (input) => ({
      bucket: input.bucket,
      key: input.key,
      body: objects.get(input.key) ?? Buffer.alloc(0),
      contentType: "text/plain; charset=utf-8",
      byteSize: objects.get(input.key)?.byteLength ?? 0,
    })),
    deleteObject: vi.fn(async (input) => {
      objects.delete(input.key);
    }),
    getSignedReadUrl: vi.fn(async (input) => `https://storage.example.test/${input.key}`),
  };
}
