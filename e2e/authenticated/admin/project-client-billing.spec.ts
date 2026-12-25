/**
 * What the client pays, from a project's drawer. The second test changes a seeded project's billing
 * type and puts it back through the same dialog. Specs run side by side, so it takes a project that no
 * other spec reads: while the fee is fixed, the project has no rows among the client rates.
 */
import type { Page } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";

async function openProject(page: Page, name: string) {
  await visit(page, `/admin/projects?q=${encodeURIComponent(name)}`);
  const menu = page.getByRole("button", { name: `Open actions for ${name}` });
  const details = page.getByRole("menuitem", { name: "Open details" });
  // The menu is in the HTML before the page is interactive, and an early click does nothing.
  await expect(async () => {
    if (!(await details.isVisible())) await menu.click();
    await expect(details).toBeVisible({ timeout: 1000 });
  }).toPass();
  await details.click();
  const drawer = page.getByRole("dialog", { name, exact: true });
  await expect(drawer).toBeVisible();
  return drawer;
}

test("empties the client rate when another person is picked", async ({ page }) => {
  const drawer = await openProject(page, "Atlas Platform");
  const member = drawer.getByRole("combobox", { name: /^Member/ });
  const rate = drawer.getByLabel("Client rate per hour");

  await member.click();
  await page.getByRole("option").nth(0).click();
  await rate.fill("98");
  await member.click();
  await page.getByRole("option").nth(1).click();
  await expect(rate).toHaveValue("");
});

test("shows a new billing type in the drawer that is already open", async ({ page }) => {
  const drawer = await openProject(page, "Fenix Data Pipeline");
  const fees = drawer.getByRole("region", { name: "Project fee" });
  const dialog = page.getByRole("dialog", { name: "Edit Fenix Data Pipeline" });
  const billing = dialog.getByRole("combobox", { name: "How the client pays" });
  await expect(fees).toBeHidden();

  for (const [from, to] of [
    ["By the hour", "Fixed fee"],
    ["Fixed fee", "By the hour"],
  ]) {
    await drawer.getByRole("button", { name: "Edit", exact: true }).first().click();
    await expect(billing).toContainText(from);
    await billing.click();
    await page.getByRole("option", { name: to }).click();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toBeHidden();
    await expect(fees).toBeVisible({ visible: to === "Fixed fee" });
  }
});
