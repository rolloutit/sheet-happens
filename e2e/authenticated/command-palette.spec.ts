/**
 * `⌘K`, the one palette of the shell. The matching itself is unit-tested; what only a browser shows
 * is that it opens on any page, that a function lands on its open form, and that a page's own
 * commands take over on that page.
 *
 * Runs as both roles: what a member must not find is asserted from the member's own session.
 */
import { expect, test, visit } from "../fixtures";
import { openPalette } from "../palette";

test("opens on any page and is accessible", async ({ page, makeAxeBuilder }) => {
  await visit(page, "/dashboard");
  const { field, options } = await openPalette(page);

  await expect(field).toBeFocused();
  await expect(options.first()).toBeVisible();
  const { violations } = await makeAxeBuilder().include('[role="dialog"]').analyze();
  expect(violations).toEqual([]);
});

test("opens the entry dialog from another page, once", async ({ page }) => {
  await visit(page, "/dashboard");
  const { field } = await openPalette(page);

  await field.fill("új bejegyzés");
  await field.press("Enter");

  await expect(page).toHaveURL(/\/time\?new=entry$/);
  const dialog = page.getByRole("dialog", { name: "New time entry" });
  await expect(dialog).toBeVisible();

  // A second palette over it could navigate away from whatever has been typed.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Jump anywhere" })).toBeHidden();
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/time$/);
});

test("runs the time page's own commands in place", async ({ page }) => {
  await visit(page, "/time");
  const { palette, field } = await openPalette(page);

  await expect(palette.getByRole("option", { name: /^New entry/ })).toHaveCount(1);
  await field.fill("view weeks");
  await field.press("Enter");

  await expect(
    page.getByRole("navigation", { name: "View" }).getByRole("link", { name: "Weeks" }),
  ).toHaveAttribute("aria-current", "page");
});

test("switches the settings section on the settings page itself", async ({ page }) => {
  await visit(page, "/settings?section=security");
  const { field } = await openPalette(page);

  await field.fill("api tokens");
  await field.press("Enter");

  await expect(page).toHaveURL(/section=apiTokens/);
  await expect(page.getByRole("button", { name: "API tokens", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("scrolls to a settings section on a phone, every time it is asked for", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await visit(page, "/settings");
  const section = page.locator("#settings-preferences");
  // As slow as a phone: the page used to miss the second request only when React was behind.
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });

  for (let time = 0; time < 2; time += 1) {
    const { field } = await openPalette(page);
    await field.fill("settings preferences");
    await field.press("Enter");
    await expect(section).toBeInViewport();

    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(section).not.toBeInViewport();
  }
});

test("opens a chapter of the manual, also from the help page itself", async ({ page }) => {
  await visit(page, "/dashboard");

  for (const [query, id] of [
    ["security settings", "settings"],
    ["időkövetés napi", "time-tracking"],
  ]) {
    const { palette, field } = await openPalette(page);
    await field.fill(query!);
    await palette.getByRole("group", { name: "Manual" }).getByRole("option").first().click();
    await expect(page).toHaveURL(new RegExp(`/help\\?tab=manual#${id}$`));

    // Its heading is on the screen, below the header that stays on top.
    const chapter = page.locator(`#${id}`);
    await expect(chapter).toBeInViewport();
    await expect
      .poll(async () => Math.round((await chapter.boundingBox())?.y ?? -1))
      .toBeGreaterThanOrEqual(64);
    expect((await chapter.boundingBox())!.y).toBeLessThan(200);
  }
});

test("offers admin functions to admins only", async ({ page }, testInfo) => {
  await visit(page, "/dashboard");
  const { palette, field, options } = await openPalette(page);
  await field.fill("invite member");

  if (testInfo.project.name === "admin") {
    await field.press("Enter");
    await expect(page).toHaveURL(/\/admin\/people\?new=member$/);
    await expect(page.getByRole("dialog")).toBeVisible();
  } else {
    await expect(options).toHaveCount(0);
    await expect(palette.getByRole("status")).toHaveText("Nothing matches.");
  }
});
