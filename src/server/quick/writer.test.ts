// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { createQuickCostType, updateQuickExpense, uploadQuickExpense } from "./writer";

const env = { QUICK_API_TOKEN: "secret" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const created = (success_ids: number[], failure_count = 0) =>
  json({
    success_ids,
    failure_count,
    failed_ids: [],
    success_count: success_ids.length,
    errors: [],
  });

function answering(answer: Response | Error) {
  const fetchMock = vi.fn(async (...args: Parameters<typeof fetch>) => {
    void args;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { deps: { env, fetch: fetchMock as unknown as typeof fetch }, fetchMock };
}

describe("creating a cost type in QUiCK", () => {
  it("sends the name once, and answers the id", async () => {
    const { deps, fetchMock } = answering(created([7]));
    expect(await createQuickCostType("Atlas", deps)).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.quick.riport.co.hu/2/expense-types/create/");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init?.headers).toMatchObject({ Authorization: "Token secret" });
    expect(JSON.parse(String(init?.body))).toEqual({ expense_types: [{ name: "Atlas" }] });
  });

  it.each([
    ["rejected", created([], 1)],
    ["rejected", json({ _error: "x" }, 400)],
    ["unauthorized", json({ _error: "x" }, 403)],
    ["rate_limited", json({ _error: "x" }, 429)],
    // From here on it may have been created.
    ["unclear", json({}, 502)],
    ["unclear", json({}, 408)],
    ["unclear", new TypeError("fetch failed")],
    ["unclear", new DOMException("too slow", "TimeoutError")],
    ["unclear", new Response("<html>")],
    ["unclear", json({ something: "else" })],
    ["unclear", created([])],
  ])("answers %s", async (code, answer) => {
    await expect(createQuickCostType("Atlas", answering(answer).deps)).rejects.toMatchObject({
      code,
    });
  });

  it("sends nothing without a token", async () => {
    const { deps, fetchMock } = answering(created([7]));
    await expect(createQuickCostType("Atlas", { ...deps, env: {} })).rejects.toMatchObject({
      code: "not_configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("uploading a file", () => {
  const file = { filename: "E-7.pdf", bytes: Buffer.from("%PDF-1") };

  it("sends it once, and answers the id of the item", async () => {
    const { deps, fetchMock } = answering(json({ processed: [31] }, 201));
    expect(await uploadQuickExpense(file, deps)).toBe(31);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.quick.riport.co.hu/2/expenses/create/");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(String(init?.body))).toEqual({
      expenses: [{ filename: "E-7.pdf", content: "JVBERi0x" }],
    });
  });

  it.each([
    ["unclear", json({ processed: [] }, 201)],
    ["unclear", json({}, 502)],
    ["unclear", new DOMException("too slow", "TimeoutError")],
    ["rejected", json({ _error: "x" }, 400)],
  ])("answers %s", async (code, answer) => {
    await expect(uploadQuickExpense(file, answering(answer).deps)).rejects.toMatchObject({ code });
  });
});

describe("dividing an item", () => {
  it("sends only the change, and answers the item as it is then", async () => {
    const { deps, fetchMock } = answering(
      json({
        ...{ id: 31, partner: { id: 5, name: "x" }, invoice_number: "E-7" },
        ...{ currency: { id: 1, name: "HUF" }, excluded_from_accounting: false },
        editable_fields: { invoice: ["assignments"], assignment: ["id", "net_amount"] },
        assignments: [
          {
            ...{ id: 1, expense_type: { id: 7, name: "Atlas" }, vat: { id: 9, name: "27%" } },
            ...{ net_amount: "100.00", vat_amount: "27.00", tags: [{ id: 3, name: "t" }] },
          },
        ],
      }),
    );
    const change = {
      assignments: [
        { ...{ id: 1, expense_type: 7, net_amount: "100.00" }, vat_amount: "27.00", vat: 9 },
      ],
    };
    expect(await updateQuickExpense(31, change, deps)).toEqual({
      ...{ id: 31, partnerId: 5, invoiceNumber: "E-7", currencyCode: "HUF" },
      ...{ issuedOn: null, hasExchangeRate: false },
      ...{ isExcluded: false, isEditable: true, partnerName: "x", filename: null },
      ...{ fulfilledOn: null, dueOn: null, paymentMethod: null, tagIds: [] },
      lines: [
        {
          id: 1,
          costTypeId: 7,
          netCents: 10_000,
          vatCents: 2_700,
          vatId: 9,
          vatPercent: null,
          tagIds: [3],
        },
      ],
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.quick.riport.co.hu/2/expenses/31/update/");
    expect(init).toMatchObject({ method: "PATCH", redirect: "error" });
    expect(JSON.parse(String(init?.body))).toEqual(change);
  });
});
