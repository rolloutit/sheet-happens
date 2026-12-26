// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  fetchQuickUploads,
  fetchQuickCostTypes,
  fetchQuickExpense,
  fetchQuickExpenses,
  fetchQuickPartners,
  findQuickExpenses,
  findQuickPayslips,
} from "./client";

const env = { QUICK_API_TOKEN: " secret " };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function fakeQuick(...answers: (Response | Error)[]) {
  const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>) => {
    void args;
    const answer = answers.shift();
    if (!answer) throw new Error("no more answers");
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { deps: { env, fetch: fetchMock as unknown as typeof fetch }, fetchMock };
}

describe("QUiCK client", () => {
  it("can only read", () => {
    const source = readFileSync(path.join(import.meta.dirname, "client.ts"), "utf8");
    expect(source.match(/\bmethod:/g)).toHaveLength(1);
    expect(source).toContain('method: "GET"');
  });

  it("asks with the token", async () => {
    const { deps, fetchMock } = fakeQuick(json({ expense_types: [{ id: 1, name: "Atlas" }] }));
    expect(await fetchQuickCostTypes(deps)).toEqual([{ id: 1, name: "Atlas" }]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.quick.riport.co.hu/2/expense-types/");
    expect(init?.headers).toMatchObject({ Authorization: "Token secret" });
  });

  it("reads every page, and never follows a link to another address", async () => {
    const { deps, fetchMock } = fakeQuick(
      json({
        next: "https://elsewhere.example/1/partners?page=2&page_size=200",
        results: [{ id: 1, name: "Anna Example", account_number: "123" }],
      }),
      json({
        next: null,
        results: [
          {
            ...{ id: 2, name: "Client Ltd.", is_customer: true, is_vendor: false },
            ...{
              zip_code: "1000",
              city: "Mintaváros",
              address: "Fő út 1.",
              tax_number: "00000001142",
            },
          },
          { id: 3, name: "Foreign Ltd.", city: "Exampletown", address: "", tax_number: "XX 123" },
        ],
      }),
    );
    expect(await fetchQuickPartners(deps)).toEqual([
      { id: 1, name: "Anna Example", isClient: false, address: null, taxNumber: null },
      {
        ...{ id: 2, name: "Client Ltd.", isClient: true },
        ...{ address: "1000 Mintaváros, Fő út 1.", taxNumber: "00000001-1-42" },
      },
      // A town alone is not an address, and only a Hungarian number is written another way.
      { id: 3, name: "Foreign Ltd.", isClient: false, address: null, taxNumber: "XX 123" },
    ]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.quick.riport.co.hu/1/partners/?page_size=200",
      "https://api.quick.riport.co.hu/1/partners/?page_size=200&page=2",
    ]);
  });

  it("reads what was booked on which cost type, also on items QUiCK calls incomplete", async () => {
    const page = (...expenses: object[]) =>
      json({
        next: null,
        results: {
          currencies: [{ id: 1, name: "HUF" }],
          expense_types: [{ id: 7, name: "Atlas" }],
          expenses,
        },
      });
    const payslip = {
      ...{ id: 11, partner: 5, invoice_number: "AE2611", currency: 1 },
      assignments: [
        { expense_type: 7, net_amount: "1500.50" },
        { expense_type: null, net_amount: null },
      ],
    };
    const invoice = {
      ...{ id: 12, partner: 6, invoice_number: "E-7", currency: 1 },
      assignments: [{ expense_type: 7, net_amount: "20.00" }],
    };
    // The first one was completed between the two requests, so it is on both lists.
    const { deps, fetchMock } = fakeQuick(page(payslip), page(payslip, invoice));
    const booked = await fetchQuickExpenses({ from: "2026-11-01", to: "2027-01-31" }, deps);
    expect(booked.costTypeNames.get(7)).toBe("Atlas");
    expect(booked.expenses).toEqual([
      {
        ...{ id: 11, partnerId: 5, invoiceNumber: "AE2611", currencyCode: "HUF" },
        assignments: [
          { costTypeId: 7, netCents: 150_050 },
          { costTypeId: null, netCents: 0 },
        ],
      },
      {
        ...{ id: 12, partnerId: 6, invoiceNumber: "E-7", currencyCode: "HUF" },
        assignments: [{ costTypeId: 7, netCents: 2_000 }],
      },
    ]);
    const queries = fetchMock.mock.calls.map(([url]) =>
      Object.fromEntries(new URL(String(url)).searchParams),
    );
    const range = {
      ...{ date_field: "fulfilled_at", from_date: "2026-11-01", to_date: "2027-01-31" },
      page_size: "200",
    };
    expect(queries).toEqual([range, { ...range, is_incomplete: "true" }]);
  });

  it("asks for both lists of a period at once", async () => {
    const asked: string[] = [];
    let answer = () => {};
    const isAnswered = new Promise<void>((resolve) => (answer = resolve));
    const slow = async (url: string) => {
      asked.push(url);
      await isAnswered;
      return json({ next: null, results: { currencies: [], expense_types: [], expenses: [] } });
    };
    const deps = { env, fetch: slow as unknown as typeof fetch };
    const booked = fetchQuickExpenses({ from: "2026-11-01", to: "2027-01-31" }, deps);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    answer();
    expect((await booked).expenses).toEqual([]);
  });

  it("lists what was uploaded since a day, also what has no number or was taken out", async () => {
    const item = (id: number, rest: object = {}) => ({
      ...{ id, partner: null, invoice_number: null, currency: null, assignments: [], ...rest },
    });
    const list = (...expenses: object[]) =>
      json({ next: null, results: { currencies: [], expense_types: [], expenses } });
    const { deps, fetchMock } = fakeQuick(
      list(item(1, { partner: 5, invoice_number: "E-7" })),
      list(item(2)),
      list(),
      list(item(3)),
    );
    const found = await fetchQuickUploads("2026-11-01", deps);
    expect(found.map(({ id, isExcluded }) => [id, isExcluded])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    expect(found[1]).toMatchObject({ partnerId: null, invoiceNumber: "" });
    const queries = fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams);
    // By the day of the upload: the date on the invoice may not have been read.
    expect(queries.map((query) => [query.get("date_field"), query.get("from_date")])).toEqual(
      Array(4).fill(["created_at", "2026-11-01"]),
    );
    expect(
      queries.map((query) => [
        query.get("is_excluded_from_accounting"),
        query.get("is_incomplete"),
      ]),
    ).toEqual([
      ["false", "false"],
      ["false", "true"],
      ["true", "false"],
      ["true", "true"],
    ]);
  });

  it("looks for a number on all four lists, however it is written there", async () => {
    const item = (id: number, invoice_number: string) => ({
      ...{ id, partner: 5, invoice_number, currency: 1, assignments: [] },
    });
    const list = (...expenses: object[]) =>
      json({ next: null, results: { currencies: [], expense_types: [], expenses } });
    const { deps, fetchMock } = fakeQuick(
      list(item(1, "E 2026/0017")),
      list(item(2, "E-2026-00171")),
      list(),
      list(item(3, "e-2026-0017")),
    );
    const found = await findQuickExpenses("E-2026-0017", deps);
    expect(found.map(({ id, isExcluded }) => [id, isExcluded])).toEqual([
      [1, false],
      [3, true],
    ]);
    expect(found[0]!.invoiceNumber).toBe("E 2026/0017");
    const queries = fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams);
    expect(queries.map((query) => [query.get("search"), query.get("search_fields")])).toEqual(
      Array(4).fill(["0017", "invoice_number"]),
    );
    expect(
      queries.map((query) => [
        query.get("is_excluded_from_accounting"),
        query.get("is_incomplete"),
      ]),
    ).toEqual([
      ["false", "false"],
      ["false", "true"],
      ["true", "false"],
      ["true", "true"],
    ]);
    // A date would hide one that QUiCK has not read yet.
    expect(queries.some((query) => query.has("from_date"))).toBe(false);
  });

  it("finds what may be a payslip, with what the next one is filled in from", async () => {
    const page = (...expenses: object[]) =>
      json({
        next: null,
        results: { currencies: [{ id: 4, name: "HUF" }], expense_types: [], expenses },
      });
    const booked = (id: number, vat_amount: string, vats: number[], net_amount = "100.00") => ({
      ...{ id, partner: 5, invoice_number: "AE2611", currency: 4, tags: [3] },
      assignments: vats.map((vat) => ({ expense_type: 7, net_amount, vat, vat_amount })),
    });
    const uploaded = {
      ...{ id: 9, partner: null, invoice_number: null, currency: null, assignments: [] },
      artifact_filename: "Payslip.pdf",
    };
    const { deps, fetchMock } = fakeQuick(
      page(booked(1, "0.00", [60, 60]), booked(2, "27.00", [27]), booked(3, "0", [60, 61])),
      page(booked(4, "0.00", [60], "0.00")),
      page(uploaded),
      ...[page(), page(), page()],
    );
    const found = await findQuickPayslips("2611", "2026-11-20", deps);
    expect(found.map(({ id, zeroVatId, netCents }) => [id, zeroVatId, netCents])).toEqual([
      ...[
        [1, 60, 20_000],
        [2, null, 10_000],
        [3, null, 20_000],
        [4, null, 0],
        [9, null, 0],
      ],
    ]);
    expect(found[0]).toMatchObject({ currency: { id: 4, name: "HUF" }, tagIds: [3], filename: "" });
    expect(found[4]).toMatchObject({ partnerId: null, invoiceNumber: "", filename: "Payslip.pdf" });
    const queries = fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams);
    expect(queries[0]!.get("search")).toBe("2611");
    expect(queries[2]!.get("search")).toBeNull();
    expect([queries[2]!.get("date_field"), queries[2]!.get("from_date")]).toEqual([
      ...["created_at", "2026-11-20"],
    ]);

    // To fill one in from, only what has a number is needed.
    const template = fakeQuick(...[page(), page(), page(), page()]);
    expect(await findQuickPayslips("2610", null, template.deps)).toEqual([]);
    expect(template.fetchMock).toHaveBeenCalledTimes(4);
  });

  it("looks for nothing without a letter or a digit", async () => {
    const { deps, fetchMock } = fakeQuick();
    await expect(findQuickExpenses(" - ", deps)).rejects.toMatchObject({ code: "details_differ" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("knows a checked item from what can still be changed on it", async () => {
    const item = (assignment: string[]) =>
      json({
        ...{ id: 1, partner: null, invoice_number: null, currency: null, assignments: [] },
        editable_fields: { invoice: ["tags", "assignments"], assignment },
      });
    const { deps } = fakeQuick(
      item(["id", "expense_type", "tags"]),
      item(["id", "expense_type", "net_amount", "tags"]),
      json({ id: 1, assignments: [] }),
      json({}, 404),
    );
    expect(await fetchQuickExpense(1, deps)).toMatchObject({ isEditable: false, partnerId: null });
    expect(await fetchQuickExpense(1, deps)).toMatchObject({ isEditable: true });
    // When QUiCK does not say, it is left alone.
    expect(await fetchQuickExpense(1, deps)).toMatchObject({ isEditable: false });
    expect(await fetchQuickExpense(1, deps)).toBeNull();
  });

  it.each([
    ["unauthorized", json({ _error: "x" }, 401)],
    ["rate_limited", json({ _error: "x" }, 429)],
    ["unavailable", json({}, 502)],
    ["unavailable", new TypeError("fetch failed")],
    ["invalid_response", new Response("<html>")],
    ["invalid_response", json({ something: "else" })],
  ])("answers %s", async (code, answer) => {
    await expect(fetchQuickCostTypes(fakeQuick(answer).deps)).rejects.toMatchObject({ code });
  });

  it("asks nothing without a token", async () => {
    const { deps, fetchMock } = fakeQuick();
    await expect(fetchQuickCostTypes({ ...deps, env: {} })).rejects.toMatchObject({
      code: "not_configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives up rather than returning a part of an endless list", async () => {
    const page = () => json({ next: "?page=2", results: [] });
    const { deps } = fakeQuick(...Array.from({ length: 60 }, page));
    await expect(fetchQuickPartners(deps)).rejects.toMatchObject({ code: "invalid_response" });
  });
});
