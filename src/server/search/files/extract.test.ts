// @vitest-environment node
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
    });
    expect(bytes.byteLength).toBeGreaterThan(0);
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

  it("tells a protected file from a damaged one", async () => {
    expect(await extractPdfText(protectedPdf())).toEqual({ status: "protected" });
    expect(await extractPdfText(new TextEncoder().encode("%PDF-1.4 cut off"))).toEqual({
      status: "damaged",
    });
    expect(await extractPdfText(new Uint8Array())).toEqual({ status: "damaged" });
  });

  it("gives up on a file that takes too long", async () => {
    expect(await extractPdfText(page("Slow"), { timeoutMs: 1 })).toEqual({ status: "timeout" });
  });
});
