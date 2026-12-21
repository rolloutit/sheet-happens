/**
 * The attendance record (`/admin/attendance`): the preview, the "what changed since you last
 * looked" banner and the xlsx download.
 *
 * Everything literal comes from March 2025, the month of the frozen leave
 * (`FROZEN_LEAVES` in scripts/dev-seed-leave.mjs): the seed gives every employee a schedule from
 * 2024, so that month is fixed dates, fixed schedules and two fixed leaves.
 *
 * The banner test needs a record that changed after it was acknowledged. Recording and deleting a
 * leave through the UI would do it, but leave.spec.ts already covers that path and it is slow, so
 * this spec rewinds the acknowledged snapshot instead: it writes back the month as it was before
 * the frozen vacation, which is exactly what an admin who looked before the leave was recorded
 * would have stored. The spec acknowledges the month again at the end, so the row it leaves is the
 * live record.
 */
import { Client } from "pg";

import { e2eDatabaseUrl } from "../../database";
import { expect, test, visit } from "../../fixtures";

test.describe.configure({ mode: "serial" });

const FROZEN_URL = "/admin/attendance?year=2025&months=3";

test("shows the frozen month as the record will print it", async ({ page }) => {
  await visit(page, FROZEN_URL);

  const table = page.getByRole("table", { name: "Attendance record, March 2025" });
  const vacationDay = table.getByRole("row", { name: /^Mar 12 Wed/ });
  await expect(vacationDay).toContainText("Vacation");
  // Dóra's sick morning leaves her afternoon, the second half of 9–17.
  const halfDay = table.getByRole("row", { name: /^Mar 11 Tue/ });
  await expect(halfDay).toContainText("13:00–17:00 ½ sick leave");

  await expect(table).toMatchAriaSnapshot({ name: "attendance-frozen-month.aria.yml" });
});

test("lists what changed since the month was last seen", async ({ page }) => {
  test.setTimeout(90_000);
  await withE2eDatabase((database) =>
    database.query("delete from attendance_month_snapshots where year = 2025 and month = 3"),
  );

  await visit(page, FROZEN_URL);
  const seen = page.getByRole("button", { name: "Seen" });
  await expect(page.getByText("Nobody has marked March 2025 as seen yet.")).toBeVisible();
  // The first click after a navigation can land before hydration; retry until it takes.
  await expect(async () => {
    await seen.click({ timeout: 2_000 });
    await expect(page.getByText(/^Seen by Admin User, .*No changes since\.$/)).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 60_000 });

  // Rewind the acknowledged record to before the frozen vacation was recorded.
  await withE2eDatabase(async (database) => {
    const { rows } = await database.query<{ payload: SnapshotPayload }>(
      "select payload from attendance_month_snapshots where year = 2025 and month = 3",
    );
    const payload = rows[0]!.payload;
    const admin = payload.members.find(
      (member) => member.lastName === "User" && member.firstName === "Admin",
    )!;
    for (const day of [11, 12, 13]) {
      admin.cells[day] = { kind: "work", start: 540, end: 1020, minutes: 480 };
    }
    await database.query(
      `update attendance_month_snapshots set payload = $1::jsonb, payload_hash = 'rewound'
        where year = 2025 and month = 3`,
      [JSON.stringify(payload)],
    );
  });

  await visit(page, FROZEN_URL);
  const banner = page.getByRole("status", { name: "March 2025 changed since it was last seen" });
  await expect(banner).toContainText("User Admin · Mar 12: 09:00–17:00 → Vacation");
  await expect(banner).toContainText("User Admin · Mar 14: 09:00–17:00 → Vacation");
  await expect(banner.getByRole("listitem")).toHaveCount(3);

  await expect(async () => {
    await banner.getByRole("button", { name: "Seen" }).click({ timeout: 2_000 });
    await expect(banner).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByText(/^Seen by Admin User, .*No changes since\.$/)).toBeVisible();
});

test("downloads the month as an xlsx", async ({ page }) => {
  await visit(page, FROZEN_URL);

  const downloading = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download (xlsx)" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("munkaido-nyilvantartas-2025-03.xlsx");

  const response = await page.request.get("/api/admin/attendance?year=2025&months=3");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe(
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  // An xlsx is a zip archive.
  expect((await response.body()).subarray(0, 2).toString()).toBe("PK");
});

type SnapshotPayload = {
  members: Array<{ firstName: string; lastName: string; cells: unknown[] }>;
};

/** See mcp-oauth.spec.ts for why this is `pg` and the e2e URL rather than Prisma. */
async function withE2eDatabase<T>(run: (database: Client) => Promise<T>) {
  const database = new Client({ connectionString: e2eDatabaseUrl() });
  await database.connect();

  try {
    return await run(database);
  } finally {
    await database.end();
  }
}
