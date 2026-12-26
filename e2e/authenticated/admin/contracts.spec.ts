/**
 * A subcontractor order, an employment contract amendment and the notice that ends an employment, from
 * the form to the download and back. They are in one file because all fill in the one record about the
 * company.
 *
 * The seeded contractor has a rate of their own on one project and a client rate of `7777.77`
 * (scripts/dev-seed.mjs), which must not turn up anywhere on the way. One seeded employee had a raise.
 * Every document is made void and every salary removed at the end, so the spec can run again; the
 * details it fills in stay, as they are meant to.
 */
import type { Locator, Page } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";

test.describe.configure({ mode: "serial" });

const COMPANY_FIELDS = [
  "Company name",
  "Registered office",
  "Company registration number",
  "Tax number",
  "Name of the representative",
  "Title of the representative in Hungarian",
  "Place of signing",
];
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
async function fillDetails(page: Page, kind: "amendment" | "order") {
  const dialog = page.getByRole("dialog", { name: `Missing details for the ${kind}` });
  const editor = page.getByRole("article");
  await expect(dialog.getByRole("button", { name: "Save and continue" }).or(editor)).toBeVisible();
  if (await editor.isVisible()) return;

  // Our own company is folded up, and on a fresh database not all of it is known.
  const company = dialog.getByRole("group", { name: "Our company" });
  if (!(await company.getByRole("textbox").first().isVisible())) {
    await company.getByText("Our company").click();
  }
  for (const field of await dialog.getByRole("textbox").all()) {
    if (await field.inputValue()) continue;
    const email = (await field.getAttribute("type")) === "email";
    await field.fill(email ? "office@example.com" : "Example text");
  }
  if (kind === "amendment") {
    // Made-up numbers with a right check digit.
    await dialog.getByLabel("Social security number (TAJ)").fill("123 456 788");
    await dialog.getByLabel("Tax identifier").fill("8123456786");
  } else {
    await dialog.getByLabel("Is VAT added to the hourly rate?").click();
    await page.getByRole("option", { name: "Yes, + VAT" }).click();
  }
  const dates =
    kind === "amendment"
      ? ["Date of birth", "Date of the employment contract"]
      : ["Date of the framework contract"];
  for (const date of dates) {
    await dialog.getByLabel(date).click();
    await page.getByRole("button", { name: "Today" }).click();
  }
  await dialog.getByRole("button", { name: "Save and continue" }).click();
}

test("makes an order, edits it, finishes it and takes it back", async ({
  page,
  makeAxeBuilder,
}, testInfo) => {
  test.slow();
  await visit(page, "/admin/rates?tab=orders");
  const row = orderRow(page);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Missing");

  await openUntilVisible(
    row.getByRole("button", { name: /^Create order/ }),
    page.getByRole("dialog").or(page.getByRole("article")),
  );
  await fillDetails(page, "order");
  await page.waitForURL(/\/admin\/contracts\/[0-9a-f-]{36}$/);
  await page.getByRole("radio", { name: "English" }).check({ force: true });
  const sheet = page.getByRole("article", { name: "English text of the order" });
  await expect(sheet).toContainText("70 EUR");
  expect(await sheet.textContent()).not.toMatch(CLIENT_RATE);

  await test.step("the text saves itself and flags the translation", async () => {
    const task = sheet.getByRole("textbox", { name: "Task, text 4" });
    await task.fill("Rewritten by hand");
    await expect(page.getByText("The English text has changed.")).toBeVisible();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await task.press("Enter");
    await page.keyboard.type("A second paragraph");
    await expect(sheet.getByRole("textbox", { name: "Task, text 5" })).toHaveText(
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
  await visit(page, "/admin/rates?tab=orders");
  await expect(orderRow(page)).toContainText("Missing");
});

test("asks to confirm the amount before it takes a signed PDF", async ({ page }) => {
  await visit(page, "/admin/rates?tab=orders");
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
  await expect(page.getByText("The signed copy is uploaded.")).toBeVisible();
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

function salaryRow(page: Page, text: string | RegExp) {
  return page
    .getByRole("table", { name: "Base salaries and amendments by person" })
    .getByRole("row")
    .filter({ hasText: text });
}

test("makes an amendment for a raise, in Hungarian only", async ({
  page,
  makeAxeBuilder,
}, testInfo) => {
  test.slow();
  await visit(page, "/admin/rates?tab=salaries");
  const row = salaryRow(page, /575,000.HUF\/month/);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Missing");
  await openUntilVisible(
    row.getByRole("button", { name: /^Create amendment/ }),
    page.getByRole("dialog").or(page.getByRole("article")),
  );
  await fillDetails(page, "amendment");
  await page.waitForURL(/\/admin\/contracts\/[0-9a-f-]{36}$/);

  const sheet = page.getByRole("article", { name: "Text of the amendment" });
  await expect(sheet).toContainText(/511.000/);
  await expect(sheet).toContainText(/575.000/);
  await expect(sheet).toContainText("ötszázhetvenötezer");
  await expect(sheet).toContainText("Kovács Dóra");
  await expect(page.getByRole("radio", { name: "English" })).toHaveCount(0);

  await test.step("a clause can be added, and stays after a reload", async () => {
    await sheet.getByRole("button", { name: "Add clause" }).click();
    await page.keyboard.type("Kézzel írt pont");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.reload();
    await expect(sheet).toContainText("Kézzel írt pont");
  });

  await test.step("the editor has no WCAG 2.2 AA violations", async () => {
    const results = await makeAxeBuilder().include("main").analyze();
    await testInfo.attach("axe-results.json", {
      body: JSON.stringify(results.violations, null, 2),
      contentType: "application/json",
    });
    expect(results.violations).toEqual([]);
  });

  await page.getByRole("button", { name: "Finish and download" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("link", { name: "Word", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "PDF", exact: true })).toBeVisible();
  const { pathname } = new URL(page.url());
  const word = await page.request.get(`${pathname}/file?lang=hu&format=docx`);
  expect((await word.body()).subarray(0, 2).toString()).toBe("PK");
  const english = await page.request.get(`${pathname}/file?lang=en&format=docx`);
  expect(english.status()).toBe(404);

  await page.getByRole("button", { name: "Make void" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Make void" }).click();
  await expect(page.getByText("This amendment is void.")).toBeVisible();
  await visit(page, "/admin/rates?tab=salaries");
  await expect(salaryRow(page, /575,000.HUF\/month/)).toContainText("Missing");
});

test("asks for the salary before the first change, and offers the amendment", async ({ page }) => {
  await visit(page, "/admin/rates?tab=salaries");
  const row = salaryRow(page, "Bence");
  await expect(row).toContainText("No salary");
  const dialog = page.getByRole("dialog");
  await openUntilVisible(row.getByRole("button", { name: /^Enter salary/ }), dialog);

  const salary = dialog.getByRole("region", { name: "Base salary" });
  await salary.getByLabel("New gross monthly salary").fill("623 000");
  await salary.getByLabel("Earlier gross monthly salary").fill("601 000");
  await salary.getByLabel("Since when").click();
  await page.getByRole("button", { name: "Today" }).click();
  await dialog.getByRole("button", { name: "Save change" }).click();
  await expect(
    page.getByRole("dialog", { name: "Create an amendment for the new salary?" }),
  ).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Not now" }).click();
  const changed = salaryRow(page, "Bence").filter({ hasText: "623,000" });
  await expect(changed).toContainText("Missing");

  for (const left of [1, 0]) {
    await salaryRow(page, "Bence")
      .getByRole("button", { name: /^Manage/ })
      .first()
      .click();
    await dialog
      .getByRole("button", { name: /^Remove: / })
      .first()
      .click();
    await dialog.getByRole("button", { name: "Remove salary" }).click();
    await expect(page.getByText("The salary is removed.")).toBeVisible();
    // The current and the planned salary are two rows until the page has refreshed.
    await expect(salaryRow(page, "Bence")).toHaveCount(1);
    await expect(salaryRow(page, "Bence")).toContainText(left ? "HUF/month" : "No salary");
  }
});

test("writes a notice from the form, with the reasons as typed", async ({
  page,
  makeAxeBuilder,
}, testInfo) => {
  test.slow();
  await visit(page, "/admin/people");
  await page.getByRole("link", { name: "Bence Nagy" }).first().click();
  await page.getByRole("link", { name: "End employment" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("End employment: Bence Nagy");
  const form = page.getByRole("region", { name: /^(New document|Details of the draft)$/ });
  const reason = "2026. november 10-én a cég úgy döntött, hogy a munkakört 2027-től megszünteti.";

  await expect(async () => {
    await form.getByRole("radio", { name: "By the employer's notice" }).check({ force: true });
    await expect(form.getByLabel("What happened?")).toBeVisible({ timeout: 1000 });
  }).toPass();
  // Masked, and saved by an earlier run, when the suite runs twice over one database.
  if (await form.getByRole("button", { name: "Show: Tax identifier" }).isHidden()) {
    await form.getByLabel("Tax identifier").fill("8123456786");
  }
  for (const label of ["Home address", "Job title in Hungarian"]) {
    await form.getByLabel(label).fill("Példa szöveg");
  }
  // Asked for in the first document of the company only.
  for (const label of COMPANY_FIELDS) {
    const field = form.getByLabel(label, { exact: true });
    if ((await field.isVisible()) && !(await field.inputValue())) await field.fill("Példa szöveg");
  }
  await form.getByRole("combobox", { name: "What is the reason about?" }).click();
  await page.getByRole("option", { name: "The company's operation" }).click();
  await form.getByLabel("What happened?").fill(reason);

  await test.step("the form has no WCAG 2.2 AA violations", async () => {
    const results = await makeAxeBuilder().include("main").analyze();
    await testInfo.attach("axe-results.json", {
      body: JSON.stringify(results.violations, null, 2),
      contentType: "application/json",
    });
    expect(results.violations).toEqual([]);
  });

  await form.getByRole("button", { name: /^Write the text/ }).click();
  await expect(form.getByText("A notice cannot be made without this.")).toBeVisible();
  await form.getByRole("checkbox", { name: /none of the bans applies/ }).click();
  await form.getByRole("button", { name: /^Write the text/ }).click();
  await page.waitForURL(/\/admin\/contracts\/[0-9a-f-]{36}$/);

  const sheet = page.getByRole("article", { name: "Text of the notice" });
  await expect(sheet).toContainText("Munkáltatói felmondás");
  await expect(sheet).toContainText(reason);
  await expect(sheet).toContainText("harminc napon belül keresetet");

  await page.getByRole("button", { name: "Finish and download" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("link", { name: "Word", exact: true })).toBeVisible();
  const { pathname } = new URL(page.url());
  const word = await page.request.get(`${pathname}/file?lang=hu&format=docx`);
  expect((await word.body()).subarray(0, 2).toString()).toBe("PK");

  await page.getByRole("button", { name: "Make void" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Make void" }).click();
  await expect(page.getByText(/is void\./)).toBeVisible();
});
