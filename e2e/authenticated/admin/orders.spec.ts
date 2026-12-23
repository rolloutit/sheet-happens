/**
 * A subcontractor order from the rates page to the download and back.
 *
 * The seeded contractor has a rate of their own on one project and a client rate of `7777.77`
 * (scripts/dev-seed.mjs), which must not turn up anywhere on the way. The order is made void at the
 * end, so the spec can run again; the details it fills in stay, as they are meant to.
 */
import type { Locator, Page } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";

test.describe.configure({ mode: "serial" });

const CLIENT_RATE = /7[\s,.\u00a0\u202f]?777[.,]77/;

/** A click before the page is hydrated does nothing, so it is repeated until something opens. */
async function openUntilVisible(button: Locator, dialog: Locator) {
  await expect(async () => {
    if (!(await dialog.isVisible())) await button.click();
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
}

function orderRow(page: Page) {
  return page
    .getByRole("table", { name: "Orders by person and project" })
    .getByRole("row")
    .filter({ hasText: "70 EUR/h" });
}

/** Whatever the form still asks for: everything on a fresh database, nothing on a used one. */
async function fillDetails(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Missing details for the order" });
  const editor = page.getByRole("article");
  await expect(dialog.getByRole("button", { name: "Save and continue" }).or(editor)).toBeVisible();
  if (await editor.isVisible()) return;

  for (const field of await dialog.getByRole("textbox").all()) {
    if (await field.inputValue()) continue;
    const email = (await field.getAttribute("type")) === "email";
    await field.fill(email ? "office@example.com" : "Example text");
  }
  await dialog.getByLabel("Date of the framework contract").click();
  await page.getByRole("button", { name: "Today" }).click();
  await dialog.getByLabel("Is VAT added to the hourly rate?").click();
  await page.getByRole("option", { name: "Yes, + VAT" }).click();
  await dialog.getByRole("button", { name: "Save and continue" }).click();
}

test("makes an order, edits it, finishes it and takes it back", async ({
  page,
  makeAxeBuilder,
}, testInfo) => {
  test.slow();
  await visit(page, "/admin/rates");
  const row = orderRow(page);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Missing");

  await openUntilVisible(
    row.getByRole("button", { name: /^Create order/ }),
    page.getByRole("dialog").or(page.getByRole("article")),
  );
  await fillDetails(page);
  await page.waitForURL(/\/admin\/contracts\/[0-9a-f-]{36}$/);
  await page.getByRole("radio", { name: "English" }).check({ force: true });
  const sheet = page.getByRole("article", { name: "English text of the order" });
  await expect(sheet).toContainText("70 EUR");
  expect(await sheet.textContent()).not.toMatch(CLIENT_RATE);

  await test.step("the text saves itself and flags the translation", async () => {
    const task = sheet.getByRole("textbox", { name: "Task", exact: true });
    await task.fill("Rewritten by hand");
    await expect(page.getByText("The English text has changed.")).toBeVisible();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await task.press("Enter");
    await page.keyboard.type("A second paragraph");
    await expect(sheet.getByRole("textbox", { name: "Task, text 2" })).toHaveText(
      "A second paragraph",
    );
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole("radio", { name: "English" }).check({ force: true });
    await expect(sheet).toContainText("Rewritten by hand");
    await expect(sheet).toContainText("A second paragraph");
  });

  await test.step("the editor has no WCAG 2.2 AA violations", async () => {
    const results = await makeAxeBuilder().include("main").analyze();
    await testInfo.attach("axe-results.json", {
      body: JSON.stringify(results.violations, null, 2),
      contentType: "application/json",
    });
    expect(results.violations).toEqual([]);
  });

  await test.step("a draft has no file, a finished order has one per language", async () => {
    const file = `${new URL(page.url()).pathname}/file?lang=hu&format=docx`;
    expect((await page.request.get(file)).status()).toBe(404);

    await page.getByRole("button", { name: "Finish and download" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
    await expect(page.getByRole("link", { name: "Hungarian Word" })).toBeVisible();
    await expect(sheet.getByRole("textbox")).toHaveCount(0);

    const word = await page.request.get(file);
    expect(word.status()).toBe(200);
    expect(word.headers()["content-type"]).toContain("wordprocessingml");
    expect((await word.body()).subarray(0, 2).toString()).toBe("PK");
  });

  await page.getByRole("button", { name: "Make void" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Make void" }).click();
  await expect(page.getByText("This order is void.")).toBeVisible();
  await visit(page, "/admin/rates");
  await expect(orderRow(page)).toContainText("Missing");
});

test("asks to confirm the amount before it takes a signed PDF", async ({ page }) => {
  await visit(page, "/admin/rates");
  const dialog = page.getByRole("dialog");
  await openUntilVisible(orderRow(page).getByRole("button", { name: /^Manage/ }), dialog);
  await dialog.getByRole("button", { name: "Upload an order made elsewhere" }).click();

  const submit = dialog.getByRole("button", { name: "Upload", exact: true });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "signed.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7"),
  });
  await expect(submit).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /the PDF also says 70 EUR\/h/ }).click();
  await submit.click();
  await expect(page.getByText("The signed order is uploaded.")).toBeVisible();
  await expect(orderRow(page)).toContainText("Signed");

  await orderRow(page)
    .getByRole("button", { name: /^Manage/ })
    .click();
  await dialog.getByRole("button", { name: /^Remove signed copy/ }).click();
  await dialog.getByRole("button", { name: "Remove copy" }).click();
  await expect(dialog.getByText("The signed copy is removed.")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).first().click();
  await expect(orderRow(page)).toContainText("Missing");
});
