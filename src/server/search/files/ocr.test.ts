// @vitest-environment node
/** The tests that need Tesseract and Poppler run with `pnpm test:ocr`, and in CI. */
import { execFileSync } from "node:child_process";
import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { buildSyntheticPdf } from "@/src/server/payslips/synthetic-payslip-pdf";

import { extractPdfText } from "./extract";
import { toFileWords } from "./file-words";
import { isOcrAvailable, readTsv, tesseract, UNSURE_NUMBER, type PictureText } from "./ocr";
import { pictureSize } from "./picture-size";

describe("readTsv", () => {
  it("marks the place of an unsure number when asked to", () => {
    const row = (confidence: string, word: string) =>
      ["5", "1", "1", "1", "1", "1", "0", "0", "9", "9", confidence, word].join("\t");
    const tsv = ["header", row("34", "1"), row("96", "700"), row("20", "x"), row("91", "|")];

    expect(readTsv(tsv.join("\n"))).toBe("700 |");
    expect(readTsv(tsv.join("\n"), { markUnsure: true })).toBe(
      `${UNSURE_NUMBER} 700 ${UNSURE_NUMBER}`,
    );
  });

  it("keeps the words Tesseract is sure of", () => {
    const row = (confidence: string, word?: string) =>
      [5, 1, 1, 1, 1, 1, 0, 0, 9, 9, confidence, ...(word === undefined ? [] : [word])].join("\t");
    const tsv = ["level\tpage_num", row("-1"), row("96.5", "Lázas"), row("50", "állapot")];

    expect(readTsv([...tsv, row("49.9", "|l;"), row("95", " "), ""].join("\n"))).toBe(
      "Lázas állapot",
    );
  });
});

describe("isOcrAvailable", () => {
  it("is off when it is switched off", async () => {
    expect(await isOcrAvailable({ ...process.env, OCR_DISABLED: "true" })).toBe(false);
  });
});

const note = buildSyntheticPdf(
  [
    "ORVOSI IGAZOLÁS",
    "Zuglói Háziorvosi Rendelő".replace("ő", "ö"),
    "Teszt Örs Ügyfél, TAJ szám 123 456 788",
    "A beteg 2026. november 9. napjától táppénzes állományban volt.",
    "Lázas állapot, javasolt ágynyugalom és folyadékfogyasztás.",
  ].map((text, index) => ({ text, x: 72, y: 720 - index * 28, size: 13 })),
);
const EXPECTED = ["orvosi", "igazolas", "haziorvosi", "ugyfel", "tappenzes", "agynyugalom"];

/** The note as a picture, as a scanner or a phone would hand it in. */
const picture = (format: "-png" | "-jpeg", pdf: Uint8Array = note) =>
  execFileSync("pdftoppm", ["-r", "200", format, "-"], { input: pdf, maxBuffer: 1e8 });

/** A PDF with one page per picture and no text of its own but the given one. */
function scannedPdf(jpegs: readonly Buffer[], stamp = "") {
  const objects: Buffer[] = [];
  const add = (object: string | Buffer) => objects.push(Buffer.from(object));
  const kids = jpegs.map((_, index) => `${4 + index * 3} 0 R`).join(" ");
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Kids [${kids}] /Count ${jpegs.length} >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  jpegs.forEach((jpeg, index) => {
    const at = 4 + index * 3;
    const { width, height } = pictureSize(jpeg)!;
    const content = `q 595 0 0 842 0 0 cm /I Do Q BT /F 8 Tf 20 10 Td (${stamp}) Tj ET`;
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${at + 1} 0 R ` +
        `/Resources << /XObject << /I ${at + 2} 0 R >> /Font << /F 3 0 R >> >> >>`,
    );
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    add(
      Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
            "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode " +
            `/Length ${jpeg.length} >>\nstream\n`,
        ),
        jpeg,
        Buffer.from("\nendstream"),
      ]),
    );
  });

  let body = Buffer.from("%PDF-1.4\n");
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body = Buffer.concat([
      body,
      Buffer.from(`${index + 1} 0 obj\n`),
      object,
      Buffer.from("\nendobj\n"),
    ]);
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const size = objects.length + 1;
  return Buffer.concat([
    body,
    Buffer.from(
      `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join("")}` +
        `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
    ),
  ]);
}

/** A white PNG that is small as a file and huge as a picture. */
function hugePng(side: number) {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    // The checksum is left empty: the size is read, and refused, long before.
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([1, 0], 8);
  const pixels = deflateSync(Buffer.alloc((side / 8 + 1) * side, 0xff));
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", pixels)]);
}

it("refuses a picture that is small as a file and huge unpacked", async () => {
  const bytes = hugePng(16_000);

  expect(bytes.byteLength).toBeLessThan(100_000);
  expect(await tesseract.readPhoto(bytes)).toBe("too_large");
});

describe.runIf(process.env.RUN_OCR_TESTS === "1")("tesseract", { timeout: 60_000 }, () => {
  const wordsOf = (read: PictureText) => {
    expect(read).toMatchObject({ failed: false });
    return toFileWords("", "SICK_NOTE", (read as { text: string }).text);
  };

  it("is there, with its languages", async () => {
    expect(await isOcrAvailable()).toBe(true);
  });

  it("reads a photo, whichever way up it was taken", async () => {
    const sideways = Buffer.from(
      Buffer.from(note).toString("latin1").replace("/MediaBox", "/Rotate 90 /MediaBox"),
      "latin1",
    );

    for (const bytes of [picture("-png"), picture("-jpeg"), picture("-jpeg", sideways)]) {
      const words = wordsOf(await tesseract.readPhoto(bytes));
      for (const word of EXPECTED) expect(words).toContain(` ${word} `);
      expect(words).not.toMatch(/\d/);
    }
  });

  it("reads the scanned pages of a PDF, stamped by the scanner or not", async () => {
    const page = picture("-jpeg");
    const pdf = scannedPdf([page, page], "Scanned with SomeScanner");
    const extracted = await extractPdfText(pdf);
    expect(extracted).toMatchObject({ status: "read", scannedPages: [1, 2] });

    const read = (await tesseract.readPages(pdf, [2])) as { text: string };
    const words = wordsOf(read as PictureText);
    for (const word of EXPECTED) expect(words).toContain(` ${word} `);
    expect(read.text.match(/IGAZOL/g)).toHaveLength(1);
  });

  it("finds nothing on an empty page, and says so when it could not read one", async () => {
    const empty = picture("-png", buildSyntheticPdf([]));
    expect(await tesseract.readPhoto(empty)).toEqual({ text: "", failed: false });

    const cut = picture("-png").subarray(0, 2000);
    expect(await tesseract.readPhoto(cut)).toEqual({ text: "", failed: true });
    expect(await tesseract.readPhoto(Buffer.from("no picture"))).toEqual({
      text: "",
      failed: true,
    });
    expect(await tesseract.readPages(Buffer.from("no PDF"), [1])).toEqual({
      text: "",
      failed: true,
    });
  });
});
