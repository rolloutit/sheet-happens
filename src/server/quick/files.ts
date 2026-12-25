import { z } from "zod";

import { quickConnection, REQUEST_TIMEOUT_MS, type QuickDeps } from "./client";
import { QuickError } from "./errors";

/**
 * The file of an item in QUiCK. Asking for the link is a POST there, but it changes nothing: this path
 * is the only one this file posts to (`access.test.ts` checks it).
 */
const LINKS_PATH = "/1/artifacts/expense/";
const linksSchema = z.array(z.object({ expense_id: z.number().int(), url: z.url() }));
const DOWNLOAD_TIMEOUT_MS = 30_000;
/** An invoice is at most 10 MB here, so a larger file is none of ours. */
const MAX_BYTES = 15 * 1024 * 1024;

/** Null when the item has no file, as with what came from NAV, or when it is gone from the storage. */
export async function fetchQuickFile(
  expenseId: number,
  deps: QuickDeps = {},
): Promise<Uint8Array | "too_large" | null> {
  const { baseUrl, headers } = quickConnection(deps);
  const answer = await request(
    `${baseUrl}${LINKS_PATH}`,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [expenseId] }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
    deps,
    (response) => response.json(),
  );
  const links = linksSchema.safeParse(answer);
  if (!links.success) throw new QuickError("invalid_response");
  const link = links.data.find(({ expense_id }) => expense_id === expenseId);
  if (!link) return null;
  if (new URL(link.url).protocol !== "https:") throw new QuickError("invalid_response");

  // The link is a signed one to a storage. The token has no business there.
  // A file that the storage does not give out will not be there next time either: an admin has to look.
  const isGone = (status: number) => [403, 404, 410].includes(status);
  return request(
    link.url,
    { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) },
    deps,
    async (response) => {
      if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) {
        await response.body?.cancel();
        return "too_large" as const;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.byteLength > MAX_BYTES ? ("too_large" as const) : bytes;
    },
    isGone,
  );
}

async function request<T>(
  url: string,
  init: RequestInit,
  deps: QuickDeps,
  read: (response: Response) => Promise<T>,
  isNothing: (status: number) => boolean = () => false,
): Promise<T | null> {
  let status: number;
  try {
    const options: RequestInit = { ...init, cache: "no-store", redirect: "error" };
    const response = await (deps.fetch ?? fetch)(url, options);
    if (response.ok) return await read(response);
    status = response.status;
  } catch (error) {
    throw new QuickError(error instanceof SyntaxError ? "invalid_response" : "unavailable");
  }
  if (isNothing(status)) return null;
  if (status === 429) throw new QuickError("rate_limited");
  throw new QuickError(url.endsWith(LINKS_PATH) && status === 401 ? "unauthorized" : "unavailable");
}
