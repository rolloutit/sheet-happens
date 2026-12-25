/**
 * Other people's files, tried by somebody who is not an admin: through the search, and by the
 * address of the file itself.
 *
 * The addresses come from an admin's session, which opens each of them first. Without that, a wrong
 * address would pass for a refusal. Every pair of members is tried in
 * `src/server/search/files/*.db.test.ts`; this is the same boundary through the running app.
 */
import type { APIRequestContext } from "@playwright/test";

import { expect, test, visit } from "../../fixtures";
import { openPalette } from "../../palette";

type Group = { type: string; total: number; items: { id: string; href: string; hint?: string }[] };

async function search(request: APIRequestContext, query: string): Promise<Group[]> {
  const response = await request.post("/api/search", { data: { query } });
  expect(response.status(), query).toBe(200);
  return ((await response.json()) as { groups: Group[] }).groups;
}

/** Files are read in the background, so right after the start they may still be on their way. */
async function waitForFiles(admin: APIRequestContext) {
  // "orvosi" is only inside Bence's sick note, "placeholder" only inside the invoices.
  for (const [query, type] of [
    ["orvosi", "leave"],
    ["marcus placeholder", "invoice"],
  ] as const) {
    await expect
      .poll(async () => (await search(admin, query)).map((group) => group.type), {
        timeout: 60_000,
      })
      .toContain(type);
  }
}

test("finds the words of their own files only", async ({ page, playwright, baseURL }) => {
  test.slow();
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });
  await waitForFiles(admin);
  await visit(page, "/dashboard");

  for (const query of ["orvosi", "igazolas minta", "marcus placeholder", "sara placeholder"]) {
    expect(await search(page.request, query), query).toEqual([]);
  }

  const { palette, field } = await openPalette(page);
  await field.fill("placeholder");
  const group = palette.getByRole("group", { name: "My invoices" });
  await expect(group.getByRole("option").first()).toHaveAccessibleName(/found in the file/);
  await expect(palette.getByRole("group", { name: "Invoices", exact: true })).toHaveCount(0);
  await expect(palette).not.toContainText(/not a real invoice|€|EUR/);

  // Every invoice of theirs and none beyond, although more people's hold the word.
  const own = await search(page.request, "placeholder");
  expect(own.map(({ type }) => type)).toEqual(["my-invoice"]);
  const all = (await search(admin, "placeholder")).find(({ type }) => type === "invoice");
  const byName = (await search(page.request, "számla")).find(({ type }) => type === "my-invoice");
  expect(own[0]!.total).toBe(byName?.total);
  expect(all!.total).toBeGreaterThan(own[0]!.total);

  await admin.dispose();
});

test("cannot open anybody else's file by its address", async ({ page, playwright, baseURL }) => {
  test.slow();
  const admin = await playwright.request.newContext({
    baseURL,
    storageState: "e2e/.auth/admin.json",
  });
  await waitForFiles(admin);
  const sickLeave = (await search(admin, "orvosi")).find(({ type }) => type === "leave")!.items[0]!;
  const invoice = (await search(admin, "marcus placeholder")).find(
    ({ type }) => type === "invoice",
  )!.items[0]!;
  const files = [
    `/api/leave/${sickLeave.id}/attachment`,
    `${invoice.href.split("?")[0]}/invoice/${invoice.id}`,
  ];

  for (const file of files) {
    const opened = await admin.get(file);
    expect(opened.status(), file).toBe(200);
    expect((await opened.body()).subarray(0, 5).toString(), file).toBe("%PDF-");
  }

  const nobody = "00000000-0000-4000-8000-000000000000";
  const reports = ["/admin/reports/export", "/admin/reports/export/preview"];
  for (const address of [
    ...files,
    ...reports,
    `/api/payslips/${nobody}`,
    `/time/hours-proof/${nobody}`,
    `/admin/declared-hours/hours-proof/${nobody}`,
    `${invoice.href.split("?")[0]}/hours-proof/${nobody}`,
    ...["hu", "en"].flatMap((language) =>
      ["docx", "pdf"].map(
        (format) => `/admin/contracts/${nobody}/file?lang=${language}&format=${format}`,
      ),
    ),
    `/admin/contracts/${nobody}/signed`,
    `/api/admin/sick-notes?month=2025-03`,
    `/api/admin/attendance?year=2025&months=3`,
    `/api/admin/attendance/exports/${nobody}`,
  ]) {
    // As a script would ask, and as a click on a link does.
    for (const destination of ["empty", "document"]) {
      const response = await page.request.fetch(address, {
        method: reports.includes(address) ? "POST" : "GET",
        headers: { "Sec-Fetch-Dest": destination },
        maxRedirects: 0,
      });
      const label = `${address} (${destination})`;
      expect([303, 307, 401, 403, 404], label).toContain(response.status());
      if (response.status() < 400) {
        expect(response.headers().location, label).toContain("/account-status");
      }
      expect(response.headers()["content-type"] ?? "", label).not.toMatch(/pdf|zip|sheet|image/);
    }
  }

  await admin.dispose();
});
