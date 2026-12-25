import { z } from "zod";

import {
  expenseDetailSchema,
  quickConnection,
  REQUEST_TIMEOUT_MS,
  toExpenseDetail,
  type QuickDeps,
  type QuickExpenseDetail,
} from "./client";
import { QuickError } from "./errors";

/**
 * What changes something in QUiCK. Only the queue calls it (`sends.ts`, `invoices.ts`, `payslips.ts`),
 * never a page or an action (`access.test.ts` checks it).
 *
 * A failed write says whether it may still have arrived. After `unclear` it must be looked for before
 * anything is written again; after every other code nothing has changed there.
 */

const createdSchema = z.object({
  success_ids: z.array(z.number().int()),
  failure_count: z.number().int(),
});

const uploadedSchema = z.object({ processed: z.array(z.number().int()) });
/** A file of 10 MB takes longer than a question. */
const UPLOAD_TIMEOUT_MS = 45_000;

/** Answers the id of the new type. QUiCK refuses a name it already has. */
export async function createQuickCostType(name: string, deps: QuickDeps = {}): Promise<number> {
  const body = { expense_types: [{ name }] };
  const created = await write("POST", "/2/expense-types/create/", body, createdSchema, deps);
  if (created.failure_count > 0) throw new QuickError("rejected");
  const [quickId] = created.success_ids;
  if (quickId === undefined) throw new QuickError("unclear");
  return quickId;
}

/** Answers the id of the new item. What stands in the file is read there later, not at once. */
export async function uploadQuickExpense(
  file: { filename: string; bytes: Uint8Array },
  deps: QuickDeps = {},
): Promise<number> {
  const content = Buffer.from(file.bytes).toString("base64");
  const body = { expenses: [{ filename: file.filename, content }] };
  const { processed } = await write("POST", "/2/expenses/create/", body, uploadedSchema, deps, {
    timeoutMs: UPLOAD_TIMEOUT_MS,
  });
  const [expenseId] = processed;
  if (expenseId === undefined) throw new QuickError("unclear");
  return expenseId;
}

export type QuickExpenseChange = {
  partner?: number;
  invoice_number?: string;
  /** The currency's id in QUiCK. */
  currency?: number;
  /** A moment, of which QUiCK keeps the day. */
  fulfilled_at?: string;
  /** The day of issue, although the item shows it as `issued_at`. */
  created_at?: string;
  /** Forints for one, with two decimals. */
  exchange_rate?: string;
  /** A day. */
  exchange_date?: string;
  due_at?: string;
  payment_method?: "transfer";
  /** Of the item, not of a line. */
  tags?: number[];
  /** All of them: a line that is there and not in here is deleted. One without an id is added. */
  assignments?: {
    id?: number;
    expense_type: number;
    net_amount: string;
    vat_amount?: string;
    gross_amount?: string;
    vat?: number;
    tags?: number[];
  }[];
};

/** Answers the item as it is after the change. */
export async function updateQuickExpense(
  expenseId: number,
  change: QuickExpenseChange,
  deps: QuickDeps = {},
): Promise<QuickExpenseDetail> {
  const path = `/2/expenses/${expenseId}/update/`;
  return toExpenseDetail(await write("PATCH", path, change, expenseDetailSchema, deps));
}

async function write<T>(
  method: "POST" | "PATCH",
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
  deps: QuickDeps,
  { timeoutMs = REQUEST_TIMEOUT_MS } = {},
): Promise<T> {
  const { baseUrl, headers } = quickConnection(deps);

  let response: Response;
  let answer: unknown;
  try {
    response = await (deps.fetch ?? fetch)(`${baseUrl}${path}`, {
      method,
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      // A redirect would send the same write again.
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    answer = response.ok ? await response.json() : null;
  } catch {
    throw new QuickError("unclear");
  }

  if (response.status === 401 || response.status === 403) throw new QuickError("unauthorized");
  if (response.status === 429) throw new QuickError("rate_limited");
  // Any other refusal is one of the content. A timeout on their side is not.
  if (response.status >= 400 && response.status < 500 && response.status !== 408) {
    throw new QuickError("rejected");
  }
  const parsed = schema.safeParse(answer);
  if (!response.ok || !parsed.success) throw new QuickError("unclear");
  return parsed.data;
}
