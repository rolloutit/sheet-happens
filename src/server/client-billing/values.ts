import { isDateValue } from "@/src/lib/date-values";
import { isSupportedCurrencyCode, normalizeCurrencyCode } from "@/src/lib/member-preferences";
import type { Prisma } from "@/src/server/db/generated/client";

import { ClientBillingError } from "./errors";

export type ClientBillingTx = Prisma.TransactionClient;

export type ActorContext = {
  actorMemberId: string;
  requestMetadata?: { ipAddress?: string | null; userAgent?: string | null };
};

/** Up to 12 digits before the decimal point, which is what `Decimal(14, 2)` can hold. */
const AMOUNT_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;

export function parseAmount(value: string) {
  if (!AMOUNT_PATTERN.test(value) || Number(value) <= 0) {
    throw new ClientBillingError("invalid_amount");
  }
  return Number(value).toFixed(2);
}

export function parseCurrency(value: string) {
  const code = normalizeCurrencyCode(value);
  if (!isSupportedCurrencyCode(code)) throw new ClientBillingError("invalid_currency");
  return code;
}

export function parseDay(value: string) {
  if (!isDateValue(value)) throw new ClientBillingError("invalid_date");
  return new Date(`${value}T00:00:00.000Z`);
}

export function toIsoDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function addMonthsToDay(day: string, months: number) {
  const date = new Date(`${day}T00:00:00.000Z`);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return toIsoDay(target);
}

export function memberName(member: {
  displayName: string;
  firstName: string;
  lastName: string;
  email: string;
}) {
  return (
    member.displayName.trim() ||
    [member.firstName.trim(), member.lastName.trim()].filter(Boolean).join(" ") ||
    member.email
  );
}
