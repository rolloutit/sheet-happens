import { z } from "zod";

import { invoiceNumberKey, normalizeTypography } from "@/src/server/invoices/invoice-number";
import type { ObjectStorage } from "@/src/server/storage";

import { QuickError } from "./errors";

/**
 * Reads from the QUiCK API. There is no way to write here on purpose: `get` is the only request this
 * file makes, so nothing that calls it can change the books (`client.test.ts` checks it). What writes is
 * in `writer.ts`.
 */

const DEFAULT_API_URL = "https://api.quick.riport.co.hu";
export const REQUEST_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 200;
/** More than this is not a list this company has; stop rather than loop. */
const MAX_PAGES = 50;

export const QUICK_ENV = { token: "QUICK_API_TOKEN", url: "QUICK_API_URL" } as const;

export type QuickDeps = {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  /** Where the files to be uploaded are. */
  storage?: () => ObjectStorage;
  /** Reads what stands in a file from QUiCK. */
  readFile?: (bytes: Uint8Array) => Promise<QuickFileText>;
};
/** `isWhole`: nothing in it was left unread, so what is not in the text is not in the file either. */
export type QuickFileText = {
  text: string;
  isWhole: boolean;
  /** Read from a scan or a photo, where words can be lost without a sign of it. */
  isPicture?: boolean;
};

export type QuickRemoteCostType = { id: number; name: string };
export type QuickPartner = { id: number; name: string };
export type QuickListedPartner = QuickPartner & {
  /** Only ever billed by us, so no invoice or payslip is under their name. */
  isClient: boolean;
  /** In one line, like on an invoice. Null when QUiCK has no more than a town. */
  address: string | null;
  taxNumber: string | null;
};
export type QuickExpense = {
  id: number;
  partnerId: number | null;
  invoiceNumber: string;
  /** Null when QUiCK did not say which currency the id stands for. */
  currencyCode: string | null;
  /** What was booked on each cost type, net. The type is null while nobody has chosen one. */
  assignments: { costTypeId: number | null; netCents: number }[];
};

/** A net amount of one cost type, as it stands on an item. */
export type QuickExpenseLine = {
  id: number;
  costTypeId: number | null;
  /** Null while QUiCK has not read the file, or found nothing in it. */
  netCents: number | null;
  vatCents: number | null;
  vatId: number | null;
  /** Of that rate, like 27. Null when QUiCK does not say. */
  vatPercent: number | null;
  tagIds: number[];
};
export type QuickExpenseDetail = {
  id: number;
  partnerId: number | null;
  partnerName: string | null;
  filename: string | null;
  invoiceNumber: string;
  currencyCode: string | null;
  /** Taken out of the accounting by somebody. */
  isExcluded: boolean;
  /** Whether the amounts of the lines can still be changed. They cannot once it is checked. */
  isEditable: boolean;
  /** Days like `2026-11-30`. */
  issuedOn: string | null;
  fulfilledOn: string | null;
  dueOn: string | null;
  /** QUiCK gives a rate of 1 to an item that has none yet. */
  hasExchangeRate: boolean;
  paymentMethod: string | null;
  tagIds: number[];
  lines: QuickExpenseLine[];
};

/** An item that may be the payslip of a month, with what the next payslip can be filled in from. */
export type QuickPayslipItem = {
  id: number;
  partnerId: number | null;
  invoiceNumber: string;
  isExcluded: boolean;
  filename: string;
  netCents: number;
  currency: QuickRemoteCostType | null;
  /** The one VAT rate of all its lines, if it adds nothing to the amounts. */
  zeroVatId: number | null;
  tagIds: number[];
};

const id = z.number().int();
const named = z.object({ id, name: z.string() });
const costTypesSchema = z.object({ expense_types: z.array(named) });
const written = z.union([z.string(), z.number()]).nullish();
const partnersSchema = z.object({
  next: z.string().nullish(),
  results: z.array(
    named.extend({
      ...{ is_customer: z.boolean().nullish(), is_vendor: z.boolean().nullish() },
      ...{ zip_code: written, city: written, address: written, tax_number: written },
    }),
  ),
});
const expensesSchema = z.object({
  next: z.string().nullish(),
  results: z.object({
    currencies: z.array(named),
    expense_types: z.array(named),
    expenses: z.array(
      z.object({
        id,
        partner: id.nullish(),
        invoice_number: z.string().nullish(),
        currency: id.nullish(),
        artifact_filename: z.string().nullish(),
        tags: z.array(id).nullish(),
        assignments: z.array(
          z.object({
            expense_type: id.nullish(),
            net_amount: z.union([z.string(), z.number()]).nullish(),
            vat: id.nullish(),
            vat_amount: z.union([z.string(), z.number()]).nullish(),
          }),
        ),
      }),
    ),
  }),
});

const money = z.union([z.string(), z.number()]).nullish();
const reference = z.object({ id: id.nullish(), name: z.string().nullish() }).nullish();
export const expenseDetailSchema = z.object({
  id,
  partner: reference,
  ...{ invoice_number: z.string().nullish(), artifact_filename: z.string().nullish() },
  currency: reference,
  excluded_from_accounting: z.boolean().nullish(),
  ...{ fulfilled_at: z.string().nullish(), due_at: z.string().nullish() },
  ...{ issued_at: z.string().nullish(), exchange_date: z.string().nullish() },
  exchange_rate: money,
  payment_method: z.string().nullish(),
  tags: z.array(z.object({ id })).nullish(),
  editable_fields: z
    .object({ invoice: z.array(z.string()), assignment: z.array(z.string()) })
    .nullish(),
  assignments: z.array(
    z.object({
      id,
      ...{ expense_type: reference, net_amount: money, vat_amount: money },
      vat: z.object({ id: id.nullish(), percent: money }).nullish(),
      tags: z.array(z.object({ id })).nullish(),
    }),
  ),
});

export function isQuickConfigured(env: QuickDeps["env"] = process.env) {
  return Boolean(env[QUICK_ENV.token]?.trim());
}

export async function fetchQuickCostTypes(deps: QuickDeps = {}): Promise<QuickRemoteCostType[]> {
  const { expense_types } = await get("/2/expense-types/", {}, costTypesSchema, deps);
  return expense_types;
}

/** What an order says about a business, and the kind. Bank accounts have no business here. */
export async function fetchQuickPartners(deps: QuickDeps = {}): Promise<QuickListedPartner[]> {
  const partners: QuickListedPartner[] = [];
  await eachPage("/1/partners/", {}, partnersSchema, deps, (page) => {
    partners.push(
      ...page.results.map(({ id, name, is_customer, is_vendor, ...partner }) => ({
        ...{ id, name },
        // Left empty on some of them, and then it says nothing.
        isClient: is_customer === true && is_vendor === false,
        address: toAddress(partner),
        taxNumber: toTaxNumber(partner.tax_number),
      })),
    );
  });
  return partners;
}

type Written = z.infer<typeof written>;
const trimmed = (value: Written) => String(value ?? "").trim();

function toAddress(partner: { zip_code?: Written; city?: Written; address?: Written }) {
  const street = trimmed(partner.address);
  if (!street) return null;
  const town = [partner.zip_code, partner.city].map(trimmed).filter(Boolean).join(" ");
  return town ? `${town}, ${street}` : street;
}

/** QUiCK keeps a Hungarian one without its hyphens: `12345678142` is `12345678-1-42`. */
function toTaxNumber(value: Written) {
  return trimmed(value).replace(/^(\d{8})(\d)(\d{2})$/, "$1-$2-$3") || null;
}

/**
 * Everything with a fulfilment date in the range, both ends included. QUiCK leaves an item out of its
 * list while something is missing from it, also when it has a partner and a number, unless it is
 * asked for those. They are there as well, so both lists are read.
 */
export async function fetchQuickExpenses(
  range: { from: string; to: string },
  deps: QuickDeps = {},
): Promise<{ expenses: QuickExpense[]; costTypeNames: Map<number, string> }> {
  // By id: somebody may complete an item between the two lists.
  const expenses = new Map<number, QuickExpense>();
  const costTypeNames = new Map<number, string>();
  const query = { date_field: "fulfilled_at", from_date: range.from, to_date: range.to };

  // At once: a list takes QUiCK seconds, and somebody is waiting for both.
  const lists = await Promise.all(
    [query, { ...query, is_incomplete: "true" }].map(async (list) => {
      const pages: z.infer<typeof expensesSchema>[] = [];
      await eachPage("/2/expenses/", list, expensesSchema, deps, (page) => pages.push(page));
      return pages;
    }),
  );
  for (const page of lists.flat()) {
    for (const { id, name } of page.results.expense_types) costTypeNames.set(id, name);
    for (const expense of toExpenses(page)) expenses.set(expense.id, expense);
  }
  return { expenses: [...expenses.values()], costTypeNames };
}

/**
 * The items with this number, whoever they are from and whenever they are dated. An item somebody took
 * out of the accounting, or that is incomplete, is on none of the other lists, so all four are read.
 *
 * The signs in the number are ignored, so `2026/17` also answers `2026-17`: the caller has to tell
 * the same number from a similar one.
 */
export async function findQuickExpenses(
  invoiceNumber: string,
  deps: QuickDeps = {},
): Promise<(QuickExpense & { isExcluded: boolean })[]> {
  const partsOf = (number: string) => invoiceNumberKey(number).match(/[\p{L}\p{N}]+/gu) ?? [];
  const key = partsOf(invoiceNumber).join("");
  // QUiCK looks for a part of the number as it is written there, so for one without any signs. Of two
  // that are as long, the last one is seldom the year.
  const [part] = (normalizeTypography(invoiceNumber).match(/[\p{L}\p{N}]+/gu) ?? [])
    .reverse()
    .sort((left, right) => right.length - left.length);
  if (!part) throw new QuickError("details_differ");

  const found = new Map<number, QuickExpense & { isExcluded: boolean }>();
  for (const isExcluded of [false, true]) {
    for (const isIncomplete of [false, true]) {
      const query = {
        ...{ search: part, search_fields: "invoice_number" },
        ...{ is_excluded_from_accounting: `${isExcluded}`, is_incomplete: `${isIncomplete}` },
      };
      await eachPage("/2/expenses/", query, expensesSchema, deps, (page) => {
        for (const expense of toExpenses(page)) {
          if (partsOf(expense.invoiceNumber).join("") !== key) continue;
          found.set(expense.id, { ...expense, isExcluded });
        }
      });
    }
  }
  return [...found.values()];
}

/**
 * Everything that got into QUiCK since a day, whatever is written on it: also what has no number, no
 * partner or a wrong date yet, and what was taken out of the accounting.
 */
export async function fetchQuickUploads(
  since: string,
  deps: QuickDeps = {},
): Promise<(QuickExpense & { isExcluded: boolean })[]> {
  const found = new Map<number, QuickExpense & { isExcluded: boolean }>();
  for (const isExcluded of [false, true]) {
    for (const isIncomplete of [false, true]) {
      const query = {
        ...{ date_field: "created_at", from_date: since },
        ...{ is_excluded_from_accounting: `${isExcluded}`, is_incomplete: `${isIncomplete}` },
      };
      await eachPage("/2/expenses/", query, expensesSchema, deps, (page) => {
        for (const expense of toExpenses(page)) found.set(expense.id, { ...expense, isExcluded });
      });
    }
  }
  return [...found.values()];
}

/**
 * What may be the payslip of a month: every item with the month in its number, and every incomplete one
 * uploaded since `uploadedSince`, because nobody may have given that one a number yet. With `null` only
 * the first. The caller has to tell whose they are.
 */
export async function findQuickPayslips(
  code: string,
  uploadedSince: string | null,
  deps: QuickDeps = {},
): Promise<QuickPayslipItem[]> {
  const found = new Map<number, QuickPayslipItem>();
  for (const isExcluded of [false, true]) {
    const read = (page: z.infer<typeof expensesSchema>) => {
      for (const item of toPayslipItems(page, isExcluded)) found.set(item.id, item);
    };
    const query = { is_excluded_from_accounting: `${isExcluded}` };
    const byNumber = { ...query, search: code, search_fields: "invoice_number" };
    for (const is_incomplete of ["false", "true"]) {
      await eachPage("/2/expenses/", { ...byNumber, is_incomplete }, expensesSchema, deps, read);
    }
    if (uploadedSince === null) continue;
    const uploaded = {
      ...{ ...query, is_incomplete: "true" },
      ...{ date_field: "created_at", from_date: uploadedSince },
    };
    await eachPage("/2/expenses/", uploaded, expensesSchema, deps, read);
  }
  return [...found.values()];
}

/** One item with its lines. Null when it is gone. */
export async function fetchQuickExpense(
  expenseId: number,
  deps: QuickDeps = {},
): Promise<QuickExpenseDetail | null> {
  const expense = await get(`/2/expenses/${expenseId}/`, {}, expenseDetailSchema, deps, {
    orNull: true,
  });
  return expense && toExpenseDetail(expense);
}

export function toExpenseDetail(expense: z.infer<typeof expenseDetailSchema>): QuickExpenseDetail {
  const { invoice = [], assignment = [] } = expense.editable_fields ?? {};
  return {
    id: expense.id,
    partnerId: expense.partner?.id ?? null,
    partnerName: expense.partner?.name ?? null,
    filename: expense.artifact_filename || null,
    invoiceNumber: expense.invoice_number ?? "",
    currencyCode: expense.currency?.name ?? null,
    isExcluded: expense.excluded_from_accounting ?? false,
    isEditable: invoice.includes("assignments") && assignment.includes("net_amount"),
    issuedOn: expense.issued_at?.slice(0, 10) || null,
    fulfilledOn: expense.fulfilled_at?.slice(0, 10) || null,
    dueOn: expense.due_at?.slice(0, 10) || null,
    hasExchangeRate:
      Boolean(expense.exchange_date) || ![0, 1].includes(Number(expense.exchange_rate ?? 0)),
    paymentMethod: expense.payment_method || null,
    tagIds: (expense.tags ?? []).map((tag) => tag.id),
    lines: expense.assignments.map((line) => ({
      id: line.id,
      costTypeId: line.expense_type?.id ?? null,
      ...{ netCents: toCents(line.net_amount), vatCents: toCents(line.vat_amount) },
      ...{ vatId: line.vat?.id ?? null, vatPercent: toPercent(line.vat?.percent) },
      tagIds: (line.tags ?? []).map((tag) => tag.id),
    })),
  };
}

function toPercent(percent: string | number | null | undefined) {
  if (percent === null || percent === undefined || percent === "") return null;
  return Number.isFinite(Number(percent)) ? Number(percent) : null;
}

function toCents(amount: string | number | null | undefined) {
  if (amount === null || amount === undefined) return null;
  const cents = Math.round(Number(amount) * 100);
  if (!Number.isFinite(cents)) throw new QuickError("invalid_response");
  return cents;
}

function toExpenses({ results }: z.infer<typeof expensesSchema>): QuickExpense[] {
  const currencies = new Map(results.currencies.map(({ id, name }) => [id, name]));
  return results.expenses.map((expense) => ({
    id: expense.id,
    partnerId: expense.partner ?? null,
    invoiceNumber: expense.invoice_number ?? "",
    currencyCode: currencies.get(expense.currency ?? -1) ?? null,
    assignments: expense.assignments.map(({ expense_type, net_amount }) => ({
      costTypeId: expense_type ?? null,
      netCents: toCents(net_amount) ?? 0,
    })),
  }));
}

function toPayslipItems(
  { results }: z.infer<typeof expensesSchema>,
  isExcluded: boolean,
): QuickPayslipItem[] {
  const currencies = new Map(results.currencies.map((currency) => [currency.id, currency]));
  return results.expenses.map(({ assignments, ...expense }) => {
    const vatIds = new Set(assignments.map(({ vat }) => vat ?? null));
    const hasVat = assignments.some(({ vat_amount }) => (toCents(vat_amount) ?? 0) !== 0);
    // Without an amount nothing says what the rate is.
    const isKnown = assignments.some(({ net_amount }) => (toCents(net_amount) ?? 0) !== 0);
    return {
      ...{ id: expense.id, partnerId: expense.partner ?? null, isExcluded },
      ...{ invoiceNumber: expense.invoice_number ?? "", filename: expense.artifact_filename ?? "" },
      netCents: assignments.reduce((sum, line) => sum + (toCents(line.net_amount) ?? 0), 0),
      currency: currencies.get(expense.currency ?? -1) ?? null,
      zeroVatId: isKnown && !hasVat && vatIds.size === 1 ? [...vatIds][0]! : null,
      tagIds: expense.tags ?? [],
    };
  });
}

export function quickConnection(deps: QuickDeps) {
  const env = deps.env ?? process.env;
  const token = env[QUICK_ENV.token]?.trim();
  if (!token) throw new QuickError("not_configured");
  return {
    baseUrl: (env[QUICK_ENV.url]?.trim() || DEFAULT_API_URL).replace(/\/$/, ""),
    headers: { Authorization: `Token ${token}`, Accept: "application/json" },
  };
}

async function eachPage<T extends { next?: string | null }>(
  path: string,
  query: Record<string, string>,
  schema: z.ZodType<T>,
  deps: QuickDeps,
  read: (page: T) => void,
) {
  let params: Record<string, string> = { ...query, page_size: String(PAGE_SIZE) };
  for (let pages = 0; pages < MAX_PAGES; pages += 1) {
    const page = await get(path, params, schema, deps);
    read(page);
    if (!page.next) return;
    // Only the query of the link: the token never goes to an address that came in an answer.
    const next = Object.fromEntries(new URLSearchParams(page.next.split("?")[1] ?? ""));
    if (Object.keys(next).length === 0) throw new QuickError("invalid_response");
    params = { ...params, ...next };
  }
  // Half of a list would report the rest as not booked.
  throw new QuickError("invalid_response");
}

function get<T>(
  ...args: [string, Record<string, string>, z.ZodType<T>, QuickDeps, { orNull: true }]
): Promise<T | null>;
function get<T>(...args: [string, Record<string, string>, z.ZodType<T>, QuickDeps]): Promise<T>;
async function get<T>(
  path: string,
  query: Record<string, string>,
  schema: z.ZodType<T>,
  deps: QuickDeps,
  { orNull = false } = {},
): Promise<T | null> {
  const { baseUrl, headers } = quickConnection(deps);
  const search = new URLSearchParams(query).toString();

  let response: Response;
  let body: unknown;
  try {
    response = await (deps.fetch ?? fetch)(`${baseUrl}${path}${search ? `?${search}` : ""}`, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    body = response.ok ? await response.json() : null;
  } catch (error) {
    throw new QuickError(error instanceof SyntaxError ? "invalid_response" : "unavailable");
  }

  if (response.status === 401 || response.status === 403) throw new QuickError("unauthorized");
  if (orNull && response.status === 404) return null;
  if (response.status === 429) throw new QuickError("rate_limited");
  if (!response.ok) throw new QuickError("unavailable");
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new QuickError("invalid_response");
  return parsed.data;
}
