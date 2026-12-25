/**
 * The gross monthly base salary of the employees, over time.
 *
 * Admin only, and the only module that may read `BaseSalaryPeriod`: the employee's own pages show
 * their internal hourly rate, never this. Call it only behind `requireAdminAppMember` or
 * `requireAdminAppMemberForAction`; `access.test.ts` checks the callers.
 */
export * from "./errors";
export * from "./salaries";
