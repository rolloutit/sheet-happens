// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { fetchMnbRate } from "./mnb";

/** An answer as the service gives it: newest first, with a decimal comma. */
const answer = (days: Record<string, string>, curr = "EUR", unit = 1) =>
  `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><GetExchangeRatesResponse ` +
  `xmlns="http://www.mnb.hu/webservices/"><GetExchangeRatesResult>&lt;MNBExchangeRates&gt;` +
  Object.entries(days)
    .map(
      ([day, rate]) =>
        `&lt;Day date="${day}"&gt;&lt;Rate unit="${unit}" curr="${curr}"&gt;${rate}&lt;/Rate&gt;&lt;/Day&gt;`,
    )
    .join("") +
  `&lt;/MNBExchangeRates&gt;</GetExchangeRatesResult></GetExchangeRatesResponse></s:Body></s:Envelope>`;
const asking = (body: string | Error, status = 200) =>
  vi.fn(async (...args: Parameters<typeof fetch>) => {
    void args;
    if (body instanceof Error) throw body;
    return new Response(body, { status });
  });
const rateOn = (day: string, body: string | Error, { today = "2026-12-01", status = 200 } = {}) =>
  fetchMnbRate("EUR", day, { today, fetch: asking(body, status) });

const october = answer({ "2026-10-30": "365,80", "2026-10-29": "366,16" });

describe("the daily rate of MNB", () => {
  it("is the one published on that day", async () => {
    expect(await rateOn("2026-10-29", answer({ "2026-10-29": "366,16" }))).toEqual({
      rate: "366.16",
      publishedOn: "2026-10-29",
    });
  });

  it("is the last one before a day without a rate, such as a Saturday", async () => {
    const ask = asking(october);
    expect(await fetchMnbRate("EUR", "2026-10-31", { today: "2026-12-01", fetch: ask })).toEqual({
      ...{ rate: "365.80", publishedOn: "2026-10-30" },
    });
    const body = String(ask.mock.calls[0]![1]!.body);
    expect(body).toContain("<startDate>2026-10-19</startDate><endDate>2026-10-31</endDate>");
    expect(body).toContain("<currencyNames>EUR</currencyNames>");
  });

  it("waits while the rate of today may still be published", async () => {
    expect(await rateOn("2026-10-31", october, { today: "2026-10-31" })).toBeNull();
    expect(await rateOn("2026-10-30", october, { today: "2026-10-30" })).toMatchObject({
      rate: "365.80",
    });
  });

  it("is the last one there is for a day still to come", async () => {
    // Waiting for the rate of today would never end when it is asked for every day before noon.
    expect(await rateOn("2026-11-20", october, { today: "2026-10-31" })).toEqual({
      ...{ rate: "365.80", publishedOn: "2026-10-30" },
    });
  });

  it("is for one of a currency that is quoted for a hundred", async () => {
    const ask = asking(answer({ "2026-10-30": "215,40" }, "JPY", 100));
    expect(await fetchMnbRate("JPY", "2026-10-30", { today: "2026-12-01", fetch: ask })).toEqual({
      ...{ rate: "2.15", publishedOn: "2026-10-30" },
    });
  });

  it.each([
    ["no network", new TypeError("fetch failed"), 200],
    ["an error", october, 500],
    ["another page", "<html>365,80</html>", 200],
    ["no rate at all", answer({}), 200],
    ["another currency", answer({ "2026-10-30": "310,00" }, "USD"), 200],
    ["a rate of zero", answer({ "2026-10-30": "0,00" }), 200],
    ["a rate that is no number", answer({ "2026-10-30": "n/a" }), 200],
    ["a rate of another time", answer({ "2026-09-01": "365,80", "2026-11-05": "363,12" }), 200],
  ])("is unknown after %s", async (_what, body, status) => {
    expect(await rateOn("2026-10-31", body, { status })).toBeNull();
  });
});
