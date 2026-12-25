/**
 * What the client pays: the hourly rates, the project fees, and the hours nobody has priced.
 *
 * Admin only, and the only module that may read `ClientRatePeriod` and `ProjectFee`: the people
 * working on a project must not learn what they are sold for. Call it only behind
 * `requireAdminAppMember` or `requireAdminAppMemberForAction`; `access.test.ts` checks the callers.
 */
export * from "./assign";
export * from "./client-rates";
export * from "./errors";
export * from "./missing-rates";
export * from "./pay-change";
export * from "./project-fees";
export * from "./revenue";
export * from "./revenue-params";
export type { ActorContext } from "./values";
