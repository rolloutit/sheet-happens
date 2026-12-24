import type { ContractFieldKind } from "./fields";

/**
 * The two numbers that identify a person in Hungary. Both end in a check digit, so a mistyped one is
 * caught here instead of on a signed contract.
 */

const CHECKS: Partial<Record<ContractFieldKind, (digits: number[]) => boolean>> = {
  socialSecurityNumber: (digits) =>
    digits.length === 9 &&
    weighted(digits, (index) => (index % 2 === 0 ? 3 : 7)) % 10 === digits[8],
  taxIdentifier: (digits) =>
    digits.length === 10 &&
    digits[0] === 8 &&
    weighted(digits, (index) => index + 1) % 11 === digits[9],
};

/** Shown masked until somebody asks for it. */
export function isIdentifierKind(kind: ContractFieldKind) {
  return kind in CHECKS;
}

/** The digits alone, however they were typed: "123 456 788" and "123-456-788" are one number. */
export function normalizeIdentifier(value: string) {
  return value.replace(/[\s-]/g, "");
}

export function isValidIdentifier(kind: ContractFieldKind, value: string) {
  const plain = normalizeIdentifier(value);
  return /^\d+$/.test(plain) && Boolean(CHECKS[kind]?.([...plain].map(Number)));
}

/** Enough to tell two people apart, too little to use. */
export function maskIdentifier(value: string) {
  return "•".repeat(Math.max(0, value.length - 3)) + value.slice(-3);
}

/** All but the last digit, which is the check itself. */
function weighted(digits: number[], weight: (index: number) => number) {
  return digits.slice(0, -1).reduce((sum, digit, index) => sum + digit * weight(index), 0);
}
