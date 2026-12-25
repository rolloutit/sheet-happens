// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { buildSyntheticPdf } from "@/src/server/payslips/synthetic-payslip-pdf";

import { fetchQuickFile } from "./files";
import { compareFile, judgeText, sha256Of } from "./same-invoice";

const invoice = {
  ...{ invoiceNumber: "E-2026-11", amount: "400000.00", currencyCode: "HUF" },
  buyer: { name: "Testing Company Kft.", address: null, taxNumber: "12345678-2-42" },
  seller: { name: "Anna Example e.v.", address: null, taxNumber: "87654321-1-33" },
};
const ours = "Anna Example e.v. 87654321-1-33 / Testing Company Kft. / E-2026-11 / 400 000 Ft";
const judge = (text: string, { isWhole = true, hasOtherAmount = false } = {}) =>
  judgeText({ text, isWhole }, invoice, { hasOtherAmount });

describe("telling whether a file is our invoice", () => {
  it("needs the number, the amount and the issuer to say yes", () => {
    expect(judge(ours)).toBe("same");
    // What is there is there, even when another page could not be read.
    expect(judge(ours, { isWhole: false })).toBe("same");
    expect(judge(ours.replace("400 000", "300 000"))).toBe("unclear");
    expect(judge(ours.replace("E-2026-11", "E-2026-12"))).toBe("unclear");
    expect(judge("Other Kft. / Testing Company Kft. / E-2026-11 / 400 000 Ft")).toBe("unclear");
  });

  it("says no only to a text that was read well", () => {
    const other = "Other Kft. 11112222-2-11 / Testing Company Kft. / X-1 / 9 000 Ft";
    expect(judge(other)).toBe("other");
    expect(judge(other, { isWhole: false })).toBe("unclear");
    // A poor scan has nothing of ours on it either.
    expect(judge("l|l1 0ther Xft. 9 OOO")).toBe("unclear");
    expect(judge("A receipt, 9 000 Ft", { hasOtherAmount: true })).toBe("other");
    expect(judge(" ")).toBe("unclear");
    // Of a picture both QUiCK and we may have misread everything.
    const noise = { text: "l|l1 0ther Xft. 9 OOO", isWhole: true, isPicture: true };
    expect(judgeText(noise, invoice, { hasOtherAmount: true })).toBe("unclear");
  });

  it("cannot say no without knowing who issued ours", () => {
    const nobody = { name: null, address: null, taxNumber: null };
    expect(
      judgeText(
        { text: "Other Kft. / Testing Company Kft. / X-1", isWhole: true },
        { ...invoice, seller: nobody },
        { hasOtherAmount: true },
      ),
    ).toBe("unclear");
  });
});

describe("the file of an item in QUiCK", () => {
  const env = { QUICK_API_TOKEN: "secret" };
  const quick = (link: object[] | Response, file: () => Response = () => new Response("bytes")) => {
    const fetchMock = vi.fn(async (...[url]: Parameters<typeof fetch>) =>
      String(url).endsWith("/1/artifacts/expense/")
        ? link instanceof Response
          ? link
          : Response.json(link)
        : file(),
    );
    return { fetchMock, deps: { env, fetch: fetchMock as unknown as typeof fetch } };
  };
  const link = { expense_id: 7, url: "https://files.example/a.pdf?signature=1" };

  it("is fetched from the link without the token", async () => {
    const { deps, fetchMock } = quick([link]);
    expect(Buffer.from((await fetchQuickFile(7, deps)) as Uint8Array).toString()).toBe("bytes");
    const [asked, fetched] = fetchMock.mock.calls;
    expect(asked![1]).toMatchObject({ method: "POST", body: JSON.stringify({ ids: [7] }) });
    expect(fetched![0]).toBe(link.url);
    expect(JSON.stringify(fetched)).not.toContain("secret");
  });

  it("may be missing or too large, which is not a failure", async () => {
    expect(await fetchQuickFile(7, quick([]).deps)).toBeNull();
    const gone = () => new Response(null, { status: 404 });
    expect(await fetchQuickFile(7, quick([link], gone).deps)).toBeNull();
    const large = () => new Response("x", { headers: { "content-length": "99999999" } });
    expect(await fetchQuickFile(7, quick([link], large).deps)).toBe("too_large");
  });

  it.each([
    ["unavailable", quick([link], () => new Response(null, { status: 503 }))],
    ["unauthorized", quick(new Response(null, { status: 401 }))],
    ["rate_limited", quick(new Response(null, { status: 429 }))],
    ["invalid_response", quick([{ expense_id: 7, url: "http://files.example/a.pdf" }])],
    ["invalid_response", quick([{ nothing: 1 }])],
  ])("throws when it cannot be had: %s", async (code, { deps }) => {
    await expect(fetchQuickFile(7, deps)).rejects.toMatchObject({ code });
  });

  // A page with next to no text is taken for a scan.
  const terms = [
    "Software development services as agreed in the order of the month",
    "Payment by bank transfer within eight days of receiving the invoice",
    "Thank you for working with us, please write if anything is unclear",
  ];
  it.each([
    ["same", ["Anna Example e.v. 87654321-1-33", "E-2026-11", "Total: 400 000 HUF"]],
    ["other", ["Other Kft. 11112222-2-11", "X-1", "Total: 9 000 HUF"]],
  ])("is read from a real PDF: %s", async (verdict, lines) => {
    const pdf = buildSyntheticPdf(
      ["Invoice for Testing Company Kft.", ...lines, ...terms].map((text, index) => ({
        ...{ text, x: 72, y: 720 - index * 24 },
      })),
    );
    // Its own id: what was read is remembered by it.
    const id = verdict === "same" ? 71 : 72;
    const { deps } = quick([{ ...link, expense_id: id }], () => new Response(Buffer.from(pdf)));
    const wanted = { ...invoice, sha256: "another" };
    expect(await compareFile(id, wanted, { hasOtherAmount: false, deps })).toBe(verdict);
  });

  it("is the same without reading it when the bytes are, and is fetched once", async () => {
    const { deps, fetchMock } = quick([link]);
    const readFile = vi.fn(async () => ({ text: "", isWhole: false }));
    const compare = (sha256: string) =>
      compareFile(
        7,
        { ...invoice, sha256 },
        { hasOtherAmount: false, deps: { ...deps, readFile } },
      );
    expect(await compare(sha256Of(Buffer.from("bytes")))).toBe("same");
    expect(await compare("another")).toBe("unclear");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(readFile).toHaveBeenCalledTimes(1);
  });
});
