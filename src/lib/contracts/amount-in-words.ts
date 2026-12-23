/**
 * A Hungarian amount in words, as a contract writes it after the figures. Up to 999 999 999 999, which
 * is what the amount columns hold.
 */

const UNITS = ["", "egy", "kettő", "három", "négy", "öt", "hat", "hét", "nyolc", "kilenc"];
/** Ten and twenty change when something follows them. */
const TENS = [
  "",
  "tíz",
  "húsz",
  "harminc",
  "negyven",
  "ötven",
  "hatvan",
  "hetven",
  "nyolcvan",
  "kilencven",
];
const JOINED_TENS = ["", "tizen", "huszon", ...TENS.slice(3)];
const SCALES = ["", "ezer", "millió", "milliárd"];

export function hungarianAmountInWords(amount: string, currencyCode: string) {
  const [whole = "0", decimals = ""] = amount.split(".");
  const hundredths = Number(decimals.slice(0, 2).padEnd(2, "0"));
  const words = hungarianNumber(Number(whole));

  return [
    ...(hundredths > 0 ? [words, "egész", hungarianNumber(hundredths), "század"] : [words]),
    currencyName(currencyCode),
  ].join(" ");
}

export function hungarianNumber(value: number): string {
  if (value === 0) return "nulla";

  const groups: string[] = [];
  for (let rest = value, scale = 0; rest > 0; rest = Math.floor(rest / 1000), scale += 1) {
    const group = rest % 1000;
    if (group > 0) groups.unshift(scaled(group, scale));
  }
  // Hungarian spelling: one word up to two thousand, above that a hyphen between the groups of three.
  return groups.join(value > 2000 ? "-" : "");
}

function scaled(group: number, scale: number) {
  // "Ezer", but "egymillió".
  if (scale === 1 && group === 1) return SCALES[1]!;
  return belowThousand(group, scale > 0) + SCALES[scale]!;
}

/** `multiplies`: something is counted with it, and then two is "két". */
function belowThousand(value: number, multiplies: boolean) {
  const hundreds = Math.floor(value / 100);
  const tens = Math.floor((value % 100) / 10);
  const unit = value % 10;
  const count = (digit: number) => (digit === 2 ? "két" : UNITS[digit]!);

  return [
    hundreds > 0 ? `${hundreds === 1 ? "" : count(hundreds)}száz` : "",
    unit > 0 ? JOINED_TENS[tens]! : TENS[tens]!,
    multiplies ? count(unit) : UNITS[unit]!,
  ].join("");
}

function currencyName(code: string) {
  // The official name is "magyar forint", which nobody writes in a contract.
  if (code === "HUF") return "forint";
  return new Intl.DisplayNames(["hu"], { type: "currency" }).of(code) ?? code;
}
