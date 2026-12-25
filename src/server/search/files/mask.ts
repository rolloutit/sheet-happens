/**
 * Digits with a few characters between them: `123 456 788`, `123 - 456 - 788`, `11773016-11111018`.
 * No letter, and no comma: that one belongs to an amount, never to an identifier.
 */
const NUMBERS = /\d+(?:[^\p{L}\p{N},]{1,5}\d+)*/gu;

/**
 * Takes a person's identifiers out of a payslip's or a sick note's text: tax id, TAJ (health
 * insurance) number and bank account, written together or in groups. Amounts stay, so somebody's
 * salary can be searched for and their TAJ cannot (`docs/universal-search.md` §6).
 *
 * Leans towards taking too much: any eight digits in a row go, whatever they are.
 */
export function maskIdentifiers(text: string): string {
  return text.replaceAll(NUMBERS, (numbers) => {
    const groups = [...numbers.matchAll(/\d+/g)];
    const digits = groups.map(([group]) => group);
    const masked = new Set<number>();
    const mask = (from: number, to: number) => {
      for (let index = from; index <= to; index += 1) masked.add(index);
    };

    for (let from = 0; from < digits.length; from += 1) {
      if (digits[from]!.length >= 8) mask(from, from);

      let joined = "";
      for (let to = from; to < digits.length && joined.length < 10; to += 1) {
        joined += digits[to]!;
        if (isTajNumber(joined) || isTaxId(joined)) mask(from, to);
      }

      // An account number in fours: sixteen digits, or twenty-four.
      if (digits.slice(from, from + 4).filter((group) => group.length === 4).length === 4) {
        mask(from, from + 3);
      }
    }

    if (masked.size === 0) return numbers;
    return digits.filter((_, index) => !masked.has(index)).join(" ") || " ";
  });
}

/** Nine digits; the last is the first eight weighted 3, 7, 3, 7… */
function isTajNumber(digits: string) {
  return (
    digits.length === 9 && weigh(digits, (index) => (index % 2 === 0 ? 3 : 7)) % 10 === last(digits)
  );
}

/** Ten digits starting with 8; the last is the first nine weighted by their position. */
function isTaxId(digits: string) {
  return /^8\d{9}$/.test(digits) && weigh(digits, (index) => index + 1) % 11 === last(digits);
}

/** The weighted sum of every digit but the last, which is the check digit. */
function weigh(digits: string, weight: (index: number) => number) {
  return [...digits.slice(0, -1)].reduce(
    (sum, digit, index) => sum + Number(digit) * weight(index),
    0,
  );
}

const last = (digits: string) => Number(digits.at(-1));
