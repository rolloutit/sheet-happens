// @vitest-environment node
import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import {
  buildSyntheticPayslipPdf,
  buildSyntheticPdf,
} from "@/src/server/payslips/synthetic-payslip-pdf";

import { extractPdfText } from "./extract";
import { toFileWords } from "./file-words";

const page = (text: string) => buildSyntheticPdf([{ text, x: 72, y: 720 }]);

/** The same page behind a password: the standard handler with a key that no empty password opens. */
function protectedPdf() {
  const key = "41".repeat(32);
  const source = new TextDecoder("latin1").decode(page("Hidden words"));
  const encrypted = source.replace(
    "/Root 1 0 R",
    `/Root 1 0 R /ID [<${key}> <${key}>] /Encrypt << /Filter /Standard /V 1 /R 2 /O <${key}> /U <${key}> /P -4 >>`,
  );
  return new TextEncoder().encode(encrypted);
}

describe("extractPdfText", () => {
  it("reads a PDF and leaves the caller's bytes usable", async () => {
    const bytes = page("Parkolási díj");

    expect(await extractPdfText(bytes)).toEqual({
      status: "read",
      text: expect.stringContaining("Parkolási díj"),
      scannedPages: [1],
    });
    expect(bytes.byteLength).toBeGreaterThan(0);
  });

  it("takes a page for a scan unless it has text of its own", async () => {
    const scannedPages = async (text: string) =>
      ((await extractPdfText(page(text))) as { scannedPages: number[] }).scannedPages;

    expect(await scannedPages("Scanned with SomeScanner 1 / 1, 2026.11.13. 10:42:31")).toEqual([1]);
    expect(await scannedPages("An invoice for the work of November. ".repeat(3))).toEqual([]);
  });

  it("keeps the words of separate lines and columns apart", async () => {
    const result = await extractPdfText(buildSyntheticPayslipPdf({}));

    expect(result.status).toBe("read");
    const words = toFileWords((result as { text: string }).text, "PAYSLIP");
    for (const word of ["teszt", "elek", "november", "fizetett", "szabadsag"]) {
      expect(words).toContain(` ${word} `);
    }
    expect(words).not.toContain("1234567890");
  });

  it("keeps a line that is drawn from right to left apart, so an identifier in it is masked", async () => {
    const bytes = buildSyntheticPdf([
      { text: "123 456 788", x: 400, y: 720 },
      { text: "300 500", x: 200, y: 720 },
      { text: "Brutto", x: 72, y: 720 },
    ]);
    const { text } = (await extractPdfText(bytes)) as { text: string };

    expect(text.trim()).toBe("123 456 788 300 500 Brutto");
    expect(toFileWords(text, "PAYSLIP")).toBe(" 300 500 brutto ");
  });

  it("keeps a word in one piece when it is drawn in two", async () => {
    // "Park" is 20.57 wide in Helvetica at this size.
    const bytes = buildSyntheticPdf([
      { text: "Park", x: 72, y: 720 },
      { text: "olás", x: 92.6, y: 720 },
    ]);

    expect(await extractPdfText(bytes)).toMatchObject({
      text: expect.stringContaining("Parkolás"),
    });
  });

  it("tells a protected file from a damaged one", async () => {
    expect(await extractPdfText(protectedPdf())).toEqual({ status: "protected" });
    expect(await extractPdfText(new TextEncoder().encode("%PDF-1.4 cut off"))).toEqual({
      status: "damaged",
    });
    expect(await extractPdfText(new Uint8Array())).toEqual({ status: "damaged" });
  });

  it("gives up on a small file that unpacks to more than the thread may use", async () => {
    const packed = deflateSync(Buffer.alloc(300 * 1024 * 1024, " ")).toString("hex");
    const source = new TextDecoder("latin1")
      .decode(page("Small"))
      .replace(
        /<< \/Length \d+ >>\nstream\n[^]*?\nendstream/,
        `<< /Length ${packed.length} /Filter [/ASCIIHexDecode /FlateDecode] >>\nstream\n${packed}\nendstream`,
      );
    const bytes = new TextEncoder().encode(source);

    expect(bytes.byteLength).toBeLessThan(1024 * 1024);
    expect(await extractPdfText(bytes, { maxMemoryMb: 100 })).toEqual({ status: "memory" });
  }, 20_000);

  it("gives up on a file that takes too long", async () => {
    expect(await extractPdfText(page("Slow"), { timeoutMs: 1 })).toEqual({ status: "timeout" });
  });
});
