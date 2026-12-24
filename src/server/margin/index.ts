/**
 * What is left of the revenue after the people who worked for it are paid.
 *
 * Admin only: it joins the client rates with the salaries, so call it only behind
 * `requireAdminAppMember` or `requireAdminAppMemberForAction`. `access.test.ts` checks the callers.
 */
export * from "./errors";
export * from "./margin";
export * from "./settings";
