/**
 * Client rates and the pay-change dialog, from the admin's side.
 *
 * The amount comes from the seed (`7777.77`, scripts/dev-seed.mjs). The change the spec records
 * starts far in the future and is removed through the same screen, so the fixture stays as it was.
 */
import type { Locator } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";

test.describe.configure({ mode: "serial" });

/** The buttons are in the HTML before the page is interactive, and an early click does nothing. */
async function openUntilVisible(button: Locator, dialog: Locator) {
  await expect(async () => {
    if (!(await dialog.isVisible())) await button.click();
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
}

test("plans a client rate change and takes it back", async ({ page }) => {
  await visit(page, "/admin/rates?tab=client-rates");
  const table = page.getByRole("table", { name: "Client rates by person and project" });
  const row = table.getByRole("row").filter({ hasText: "7,777.77 EUR/h" });
  await expect(row).toHaveCount(1);

  const dialog = page.getByRole("dialog");
  await openUntilVisible(row.getByRole("button", { name: /^Change pay for/ }), dialog);
  const client = dialog.getByRole("region", { name: "Client rate" });
  await expect(client.getByText("Current rate on this day: 7,777.77 EUR/h")).toBeVisible();
  await client.getByLabel("New rate per hour").fill("7888,5");
  await dialog.getByRole("button", { name: "Save change" }).click();
  await expect(page.getByText("The pay change is saved.")).toBeVisible();
  await expect(row).toContainText("7,888.5 EUR/h from");

  await row.getByRole("button", { name: /^Client rate history/ }).click();
  const history = page.getByRole("dialog");
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await history
    .getByRole("button", { name: /^Remove the rate from/ })
    .first()
    .click();
  await history.getByRole("button", { name: "Remove rate" }).click();
  await expect(history.getByText("The client rate is removed.")).toBeVisible();
  await expect(history.getByRole("listitem")).toHaveCount(1);
});

test(
  "has no WCAG 2.2 AA violations in the pay-change dialog",
  { tag: "@a11y" },
  async ({ page, makeAxeBuilder }, testInfo) => {
    await visit(page, "/admin/rates?tab=client-rates");
    await openUntilVisible(
      page.getByRole("button", { name: /^Change pay for/ }).first(),
      page.getByRole("dialog"),
    );
    await expect(
      page.getByRole("dialog").getByRole("region", { name: "Client rate" }),
    ).toBeVisible();
    // The dialog fades in, and axe would measure the contrast of a half-transparent text.
    await page.waitForFunction(() =>
      document.getAnimations().every((animation) => animation.playState !== "running"),
    );

    const results = await makeAxeBuilder().include('[role="dialog"]').analyze();
    await testInfo.attach("axe-results.json", {
      body: JSON.stringify(results.violations, null, 2),
      contentType: "application/json",
    });
    expect(results.violations).toEqual([]);
  },
);
