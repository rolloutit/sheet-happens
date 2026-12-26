import {
  CONTRACT_FIELD_MAX_LINES,
  contractField,
  contractFieldLimit,
  isIdentifierKind,
  isValidIdentifier,
  normalizeIdentifier,
  splitLines,
  type ContractFieldKey,
} from "@/src/lib/contracts";
import { isDateValue } from "@/src/lib/date-values";

import { ContractError } from "./errors";

/** Deliberately loose, like the other addresses in the app: the mail server is the real check. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A typed detail as it is kept. Null: a required one left blank, so still an open question. */
export function normalizeField(key: ContractFieldKey, raw: string): string | null {
  const { kind, required } = contractField(key);
  const value = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n]+/gu, " ")
    .trim();
  if (!value) return required ? null : "";
  if (
    value.length > contractFieldLimit(key) ||
    splitLines(value).length > CONTRACT_FIELD_MAX_LINES
  ) {
    throw new ContractError("invalid_field");
  }
  if (kind === "email" && !EMAIL_PATTERN.test(value)) throw new ContractError("invalid_field");
  if (kind === "date" && !isDateValue(value)) throw new ContractError("invalid_field");
  if (isIdentifierKind(kind)) {
    if (!isValidIdentifier(kind, value)) throw new ContractError("invalid_identifier");
    return normalizeIdentifier(value);
  }
  if (kind === "yesNo" && value !== "yes" && value !== "no") {
    throw new ContractError("invalid_field");
  }
  if (kind === "language" && value !== "hu" && value !== "en") {
    throw new ContractError("invalid_field");
  }
  return kind === "text" ? value.replace(/\s+/g, " ") : value;
}
