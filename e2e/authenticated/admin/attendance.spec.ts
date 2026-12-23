/**
 * The attendance record (`/admin/attendance`): the preview, the "what changed since you last
 * looked" banner, the xlsx download and sending it to the accountant.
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
 *
 * The send test saves a real-looking accountant address on /settings (the default is a placeholder
 * that keeps sending off), sends through the file mailer, reads the email back out of the outbox,
 * and deletes the settings row again so the next run starts from the defaults.
 */
import { Client } from "pg";

import { e2eDatabaseUrl } from "../../database";
import { expect, test, visit } from "../../fixtures";
import { readOutbox } from "../../outbox";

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

test("keeps the names on screen while the page scrolls past them", async ({ page }) => {
  // Narrow enough that the table also scrolls sideways.
  await page.setViewportSize({ width: 480, height: 600 });
  await visit(page, FROZEN_URL);

  const table = page.getByRole("table", { name: "Attendance record, March 2025" });
  const sticky = page.getByTestId("attendance-sticky-header");
  await expect(table).toBeVisible();
  await expect(sticky).toHaveCount(0);

  const lastDay = table.getByRole("row", { name: /^Mar 31 Mon/ });
  await expect(async () => {
    await lastDay.evaluate((row) => row.scrollIntoView({ block: "center" }));
    await expect(sticky).toBeInViewport({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });

  // Every name sits over its own column, before and after scrolling sideways.
  const misalignment = () =>
    table.evaluate((element) => {
      const lefts = (links: NodeListOf<Element>) =>
        Array.from(links, (link) => link.getBoundingClientRect().left);
      const real = lefts(element.querySelectorAll("thead a"));
      const copy = lefts(document.querySelectorAll('[data-testid="attendance-sticky-header"] a'));
      if (real.length === 0 || real.length !== copy.length) return Infinity;
      return Math.max(...real.map((left, index) => Math.abs(left - copy[index]!)));
    });
  await expect.poll(misalignment).toBeLessThan(1);
  const scrolledBy = await table.evaluate((element) => {
    const scroller = element.parentElement!;
    scroller.scrollLeft = 120;
    return scroller.scrollLeft;
  });
  // Zero here means the table widened the page instead of scrolling in its own box.
  expect(scrolledBy).toBeGreaterThan(0);
  await expect.poll(misalignment).toBeLessThan(1);

  // The copy is for the eye only: the real header stays the table's one header.
  await expect(page.getByRole("columnheader", { name: "Date", exact: true })).toHaveCount(1);

  await page.getByRole("button", { name: "Mar", exact: true }).scrollIntoViewIfNeeded();
  await expect(sticky).toHaveCount(0);
});

test("lists what changed since the month was last seen", async ({ page }) => {
  test.setTimeout(90_000);
  await withE2eDatabase((database) =>
    database.query("delete from attendance_month_snapshots where year = 2025 and month = 3"),
  );

  await visit(page, FROZEN_URL);
  const seen = page.getByRole("button", { name: "Seen" });
  await expect(page.getByText("Nobody has marked March 2025 as seen yet.")).toBeVisible();
  // The first click after a navigation can land before hydration; retry until it takes. A click
  // that did take removes the button, so only click while it is still there.
  await expect(async () => {
    if (await seen.isVisible()) await seen.click({ timeout: 2_000 });
    await expect(page.getByText(/^Seen by Admin User, .*No changes since\.$/)).toBeVisible({
      timeout: 5_000,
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

  const bannerSeen = banner.getByRole("button", { name: "Seen" });
  await expect(async () => {
    if (await bannerSeen.isVisible()) await bannerSeen.click({ timeout: 2_000 });
    await expect(banner).toHaveCount(0, { timeout: 5_000 });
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

test("sends the month to the accountant set in the settings", async ({ page }) => {
  test.setTimeout(120_000);
  const accountant = "konyvelo@sheet-happens.test";
  await withE2eDatabase((database) => database.query("delete from payroll_settings"));

  try {
    // The default recipient is accountant@example.com, a placeholder: nothing can be sent yet.
    await visit(page, FROZEN_URL);
    await expect(page.getByRole("button", { name: "Send to accountant" })).toBeDisabled();
    await expect(page.getByText("Set the accountant's real address first.")).toBeVisible();

    // `?section=payroll` opens the section directly, but the e2e admin has no authenticator app,
    // and for such an admin the security setup banner takes precedence: pick it from the nav.
    await visit(page, "/settings?section=payroll");
    const addresses = page.getByRole("textbox", { name: "Accountant's addresses" });
    const form = page.locator("form").filter({ has: addresses });
    await expect(async () => {
      await page.getByRole("button", { name: "Accountant", exact: true }).click({ timeout: 2_000 });
      await expect(form.getByText("This month it reads: Munkaidőnapló")).toBeVisible({
        timeout: 2_000,
      });
    }).toPass({ timeout: 60_000 });
    await expect(async () => {
      await addresses.fill(accountant, { timeout: 2_000 });
      await form.getByRole("button", { name: "Save" }).click({ timeout: 2_000 });
      await expect(form.getByText("Accountant settings saved.")).toBeVisible({ timeout: 4_000 });
    }).toPass({ timeout: 60_000 });

    await visit(page, FROZEN_URL);
    const dialog = page.getByRole("dialog", {
      name: "Send the attendance record to the accountant",
    });
    await expect(async () => {
      if (!(await dialog.isVisible())) {
        await page.getByRole("button", { name: "Send to accountant" }).click({ timeout: 2_000 });
      }
      await expect(dialog).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
    await expect(dialog).toContainText(accountant);
    await expect(dialog).toContainText("office@rolloutit.net");
    await expect(dialog).toContainText("munkaido-nyilvantartas-2025-03.xlsx");
    await expect(dialog.getByRole("textbox", { name: "Subject" })).toHaveValue(
      "Munkaidőnapló 2025 március",
    );

    const sentAfter = new Date().toISOString();
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Attendance record sent to the accountant.")).toBeVisible();
    await expect(dialog).toHaveCount(0);

    const mail = (await readOutbox())
      .reverse()
      .find((entry) => entry.sentAt >= sentAfter && entry.subject === "Munkaidőnapló 2025 március");
    expect(mail).toMatchObject({
      to: [accountant],
      cc: ["office@rolloutit.net"],
      replyTo: "admin@example.com",
      attachments: [
        {
          filename: "munkaido-nyilvantartas-2025-03.xlsx",
          contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      ],
    });

    // The send log keeps the workbook that went out.
    const log = page.getByRole("table", {
      name: "Attendance records sent to the accountant in 2025",
    });
    const row = log.getByRole("row").filter({ hasText: accountant }).first();
    await expect(row).toContainText("Sent");
    const href = await row.getByRole("link", { name: "Spreadsheet (March)" }).getAttribute("href");
    const stored = await page.request.get(href!);
    expect(stored.status()).toBe(200);
    expect((await stored.body()).subarray(0, 2).toString()).toBe("PK");
  } finally {
    await withE2eDatabase((database) => database.query("delete from payroll_settings"));
  }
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
