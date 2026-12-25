export type ContractActionError = { status: "error"; message: string; code?: "conflict" };

/** Every action here answers with its data or with a sentence to show, never with a throw. */
export type ContractActionResult<T = null> =
  { status: "success"; message?: string; data: T } | ContractActionError;
