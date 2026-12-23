import { Client } from "pg";

import { databaseConnectionString } from "./client";

/**
 * Runs `work` in one instance of the app at a time. The lock lives on a connection of its own, so it
 * is released even when the process dies, and an instance that does not get it skips the run.
 */
export async function withAdvisoryLock<T>(
  { id, name }: { id: string; name: string },
  work: () => Promise<T>,
) {
  const lockClient = new Client({ connectionString: databaseConnectionString });
  // Idle while `work` runs. Without a listener, a connection lost meanwhile would end the process.
  lockClient.on("error", (error) => console.error(`[${name}] Lost the lock connection.`, error));
  await lockClient.connect();
  let acquired = false;

  try {
    const result = await lockClient.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock($1::bigint) AS acquired",
      [id],
    );
    acquired = result.rows[0]?.acquired === true;
    if (!acquired) {
      return { status: "skipped" as const, reason: "locked_by_other_instance" as const };
    }
    return await work();
  } finally {
    if (acquired) {
      await lockClient
        .query("SELECT pg_advisory_unlock($1::bigint)", [id])
        .catch((error) => console.error(`[${name}] Failed to release advisory lock.`, error));
    }
    await lockClient
      .end()
      .catch((error) => console.error(`[${name}] Failed to close lock connection.`, error));
  }
}
