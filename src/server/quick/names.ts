import { foldForSearch } from "@/src/lib/text-search";

/** What two names of a cost type are compared by: case, accents and spacing do not make a new one. */
export function nameKey(name: string) {
  return foldForSearch(name).folded.replace(/\s+/g, " ").trim();
}

/**
 * Whether two names have a word in common, like `Atlas` and `Atlas - Places`. Too careful on purpose:
 * it decides what is not created without asking.
 */
export function resembles(left: string, right: string) {
  const longOf = (name: string) => wordsOf(nameKey(name)).filter((word) => word.length > 2);
  const words = new Set(longOf(left));
  const joined = [left, right].map((name) => nameKey(name).replace(/[^\p{L}\p{N}]+/gu, ""));
  return joined[0] === joined[1] || longOf(right).some((word) => words.has(word));
}

/** The one option with the same name. With two of them there is nothing to suggest. */
export function suggestByName<T extends { name: string }>(
  name: string,
  options: readonly T[],
): T | null {
  const key = nameKey(name);
  return key ? onlyOne(options.filter((option) => nameKey(option.name) === key)) : null;
}

/** What a business has in its name next to the person's: `ev.`, a legal form, or a register number. */
const BUSINESS = /(?<!\p{L})(?:e\. ?v|ev|egyeni vallalkozo|kft|bt|kkt|zrt)(?!\p{L})\.?|\d+/gu;

/**
 * Who somebody is among the partners, by the name alone. The order of the names does not matter, and
 * QUiCK may have one more given name. Payslips are under the plain name of the person, while a sole
 * trader is often listed twice, with and without the business. With two as good, nothing is suggested.
 */
export function suggestPerson<T extends { name: string }>(
  name: string,
  partners: readonly T[],
  { isEmployee }: { isEmployee: boolean },
): T | null {
  const words = wordsOf(nameKey(name));
  if (words.length < 2) return null;
  const candidates = partners.flatMap((partner) => {
    const key = nameKey(partner.name);
    const person = key.replace(BUSINESS, " ");
    const left = wordsOf(person);
    for (const word of words) {
      const at = left.indexOf(word);
      if (at < 0) return [];
      left.splice(at, 1);
    }
    return left.length > 1
      ? []
      : [{ partner, isBusiness: person !== key, isExact: left.length === 0 }];
  });
  for (const isExact of [true, false]) {
    for (const isBusiness of isEmployee ? [false] : [true, false]) {
      const found = candidates.filter(
        (candidate) => candidate.isExact === isExact && candidate.isBusiness === isBusiness,
      );
      if (found.length > 0) return onlyOne(found)?.partner ?? null;
    }
  }
  return null;
}

const wordsOf = (key: string) => key.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const onlyOne = <T>(found: readonly T[]) => (found.length === 1 ? found[0]! : null);
