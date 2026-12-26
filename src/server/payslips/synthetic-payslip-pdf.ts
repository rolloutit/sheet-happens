/**
 * A tiny hand-written PDF for tests: standard Helvetica with WinAnsi encoding, one
 * `Tf/Td/Tj` per text run at the given position, plus a classic xref table. It exists so the text
 * extraction is exercised on real PDF bytes without a real payslip ever entering the repository.
 */

export type SyntheticPdfText = { text: string; x: number; y: number; size?: number };

/** WinAnsi equals Latin-1 for the accented letters Hungarian needs apart from "ő" and "ű". */
function escapePdfString(text: string) {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code > 0xff) {
      throw new Error(`"${char}" is not in WinAnsiEncoding; keep test text to Latin-1.`);
    }
    if (char === "(" || char === ")" || char === "\\") out += `\\${char}`;
    else if (code < 0x20 || code > 0x7e) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += char;
  }
  return out;
}

export function buildSyntheticPdf(texts: readonly SyntheticPdfText[]): Uint8Array {
  return buildSyntheticPdfPages([texts]);
}

/** The same with a page for each list of texts, all of them on the one font. */
export function buildSyntheticPdfPages(
  pages: ReadonlyArray<readonly SyntheticPdfText[]>,
): Uint8Array {
  const FONT = 3;
  const pageObject = (index: number) => FONT + 1 + index * 2;

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${pageObject(index)} 0 R`).join(" ")}] ` +
      `/Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ...pages.flatMap((texts, index) => {
      const stream = texts
        .map(
          ({ text, x, y, size = 10 }) =>
            `BT /F1 ${size} Tf ${x} ${y} Td (${escapePdfString(text)}) Tj ET`,
        )
        .join("\n");
      return [
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] " +
          `/Contents ${pageObject(index) + 1} 0 R /Resources << /Font << /F1 ${FONT} 0 R >> >> >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];

  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  // Every character is ASCII (non-ASCII text is escaped), so one byte per character.
  return new TextEncoder().encode(body);
}

export type SyntheticPayslip = {
  name?: string;
  taxIdentifier?: string;
  header?: string;
  total?: string;
  used?: string;
  available?: string;
  /** Next to "Összes járandóság:". Not printed by default. */
  gross?: string;
  /** Next to "Besorolási bér (Ft/hó):". The line is not there by default. */
  base?: string;
  /** Next to "Rendszeres jövedelem:", together with `base`. */
  regular?: string;
  omitLeaveBlock?: boolean;
  /** The line under the employee's name, and the one under the employer's. Not printed by default. */
  address?: string;
  employerSeat?: string;
  /** A "Munkabér" line. Not printed by default. */
  wage?: boolean;
  employerTaxNumber?: string;
};

export function buildSyntheticPayslipPdf(payslip: SyntheticPayslip) {
  return buildSyntheticPdf(syntheticPayslipTexts(payslip));
}

/** The accountant's file: a page per payslip. A list of texts makes a page of something else. */
export function buildSyntheticPayslipBatchPdf(
  pages: ReadonlyArray<SyntheticPayslip | readonly SyntheticPdfText[]>,
) {
  return buildSyntheticPdfPages(
    pages.map((page) =>
      Array.isArray(page) ? page : syntheticPayslipTexts(page as SyntheticPayslip),
    ),
  );
}

/** A payslip-shaped page for a fake employee, content stream deliberately out of reading order. */
function syntheticPayslipTexts(options: SyntheticPayslip): SyntheticPdfText[] {
  const {
    name = "Teszt Elek",
    taxIdentifier = "1234567890",
    header = "2026. november",
    total = "33",
    used = "11",
    available = "22",
    gross,
    base,
    regular = base,
    omitLeaveBlock = false,
    address,
    employerSeat,
    wage = false,
    employerTaxNumber = "12345678-2-18",
  } = options;
  const items: SyntheticPdfText[] = [
    { text: total, x: 126.5, y: 329.1 },
    { text: `${name} (${taxIdentifier})`, x: 15.7, y: 786.1 },
    { text: "Összes járandóság:", x: 18, y: 168.4 },
    { text: "0", x: 354.2, y: 262.4 },
    { text: "Fizetett szabadság:", x: 21, y: 713.2 },
    { text: "1", x: 131.5, y: 712.4 },
    { text: header, x: 239.2, y: 804.7 },
    { text: "B É R J E G Y Z É K", x: 217.8, y: 818.5 },
    { text: "Összes levonás:", x: 149.3, y: 168.4 },
    { text: `Teszt Kft. (${employerTaxNumber})`, x: 434.4, y: 786.1 },
  ];
  if (address) items.push({ text: address, x: 15.7, y: 773.2 });
  if (employerSeat) items.push({ text: employerSeat, x: 438.1, y: 773.2 });
  if (wage) items.push({ text: "Munkabér", x: 21, y: 740 });
  if (gross) items.push({ text: gross, x: 112, y: 167.6, size: 5 });
  if (base) {
    items.push(
      { text: base, x: 326.5, y: 749.8 },
      { text: "Besorolási bér (Ft/hó):", x: 150, y: 750.7, size: 8 },
      { text: "Ledolgozott nap:", x: 21, y: 747, size: 8 },
      { text: "18", x: 126.5, y: 746.1 },
      { text: "Rendszeres jövedelem:", x: 149.3, y: 572, size: 8 },
      { text: regular ?? base, x: 326.5, y: 571 },
    );
  }
  if (!omitLeaveBlock) {
    items.push(
      { text: "Fizetett szabadság", x: 34.6, y: 344.4 },
      { text: "Összes:", x: 21, y: 330 },
      { text: used, x: 126.5, y: 317.8 },
      { text: "Eddig felhasznált:", x: 21, y: 318.7 },
      { text: available, x: 126.5, y: 293.8 },
      { text: "Felhasználható:", x: 21, y: 295.4 },
    );
  }
  return items;
}
