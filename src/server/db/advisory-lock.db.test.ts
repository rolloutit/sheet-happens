// @vitest-environment node
/** Runs with `pnpm test:db`, and is skipped by plain `pnpm test`. */
import { afterAll, describe, expect, it, vi } from "vitest";

import { withAdvisoryLock } from "./advisory-lock";
import { prisma } from "./client";

const LOCK = { id: "6001134311443839999", name: "test" };

describe.runIf(process.env.RUN_DB_TESTS === "1")("withAdvisoryLock", () => {
  afterAll(() => prisma.$disconnect());

  it("lets one run through at a time, and the next one after it", async () => {
    const outcome = await withAdvisoryLock(LOCK, () => withAdvisoryLock(LOCK, async () => "both"));
    expect(outcome).toEqual({ status: "skipped", reason: "locked_by_other_instance" });
    expect(await withAdvisoryLock(LOCK, async () => "free again")).toBe("free again");
  });

  it("finishes the work when the database drops the lock's connection meanwhile", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const outcome = await withAdvisoryLock(LOCK, async () => {
      await prisma.$queryRaw`
        SELECT pg_terminate_backend(pid) FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND database = (
          SELECT oid FROM pg_database WHERE datname = current_database())
          AND (classid::bigint << 32) + objid::bigint = ${BigInt(LOCK.id)}`;
      await vi.waitFor(() =>
        expect(log).toHaveBeenCalledWith("[test] Lost the lock connection.", expect.anything()),
      );
      return "done";
    });

    expect(outcome).toBe("done");
    log.mockRestore();
  });
});
