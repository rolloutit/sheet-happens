// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A base salary, a TAJ number or a mother's name must not turn up on a page, in a report or in an
 * agent tool because somebody wrote one `include` too many. No type error would say so, so these
 * tests read the source instead.
 */
const root = path.resolve(import.meta.dirname, "../../..");
const salaries = path.join("src", "server", "salaries");
const contracts = path.join("src", "server", "contracts");
/** Deletes the personal part of both. */
const anonymization = path.join("src", "server", "users", "anonymize-contracts.ts");

const files = ["app", "src"]
  .flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" }).map((file) =>
      path.join(dir, file),
    ),
  )
  .filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.(test|spec|stories)\.tsx?$/.test(file) &&
      !file.includes(path.join("db", "generated")),
  )
  .map((file) => ({ file, source: readFileSync(path.join(root, file), "utf8") }));

/** The Prisma models, the relations that lead to them, and the raw table names. */
const salaryAccess =
  /\bbaseSalaryPeriod\s*\.|\bbaseSalar(yPeriods|iesCreated)\s*:\s*(true\b|\{|[a-z])|\bbase_salary_periods\b/;
const profileAccess =
  /\bemployeeLegalProfile\s*\.|\bemployeeLegalProfile\s*:\s*(true\b|\{)|\bemployee_legal_profiles\b/;

const matching = (pattern: RegExp) =>
  files.filter(({ source }) => pattern.test(source)).map(({ file }) => file);
/** Imports that exist at runtime. A type import carries no data. */
const importing = (module: string) =>
  files
    .filter(({ source }) =>
      [
        ...source.matchAll(
          new RegExp(`import\\s+(type\\s+)?([^;]*?)from\\s+"@/src/server/${module}[^"]*"`, "g"),
        ),
      ].some(([, typeOnly]) => !typeOnly),
    )
    .map(({ file }) => file)
    .sort();

describe("who can reach salaries and identifiers", () => {
  it("finds the source it is meant to read", () => {
    expect(files.length).toBeGreaterThan(300);
    expect(salaryAccess.test("select: { baseSalaryPeriods: periodSelect }")).toBe(true);
    expect(profileAccess.test("include: { employeeLegalProfile: true }")).toBe(true);
  });

  it("keeps the salaries in their own module", () => {
    expect(matching(salaryAccess).filter((file) => !file.startsWith(salaries))).toEqual([
      anonymization,
    ]);
  });

  it("keeps the identifiers in the contracts module", () => {
    expect(matching(profileAccess).filter((file) => !file.startsWith(contracts))).toEqual([
      anonymization,
    ]);
  });

  it("is called from admin code only", () => {
    // A new name here needs a reason, and an admin check in front of every call.
    expect(importing("salaries")).toEqual([
      "app/admin/rates/client-billing-actions.ts",
      "app/admin/rates/client-billing-errors.ts",
      "src/server/client-billing/pay-change.ts",
      "src/server/contracts/amendments.ts",
      // Adds them up into a cost, and has an access test of its own.
      "src/server/margin/margin.ts",
      // Divides them over the cost types of QUiCK, and has an access test of its own.
      "src/server/quick/preview.ts",
      // Only ends a salary, and gives nothing back.
      "src/server/users/profile-transition.ts",
    ]);
    // `invoice-parties` is the exception: a contractor fills in what is missing of their own
    // business name, address and tax number before an upload, and only an admin gets them back.
    expect(importing("contracts")).toEqual([
      "app/admin/contracts/[documentId]/file/route.ts",
      "app/admin/contracts/[documentId]/page.tsx",
      "app/admin/contracts/[documentId]/signed/route.ts",
      "app/admin/contracts/actions.ts",
      "app/admin/contracts/route-helpers.ts",
      "app/admin/people/[memberId]/termination/page.tsx",
      "app/admin/rates/page.tsx",
      "app/admin/timesheets/actions.ts",
      "app/settings/actions.ts",
      "app/settings/page.tsx",
      "app/timesheets/actions.ts",
      "app/timesheets/page.tsx",
      "src/server/invoices/contractor-invoices.ts",
      // Only the two companies' names, addresses and tax numbers, for the admin's invoice review.
      "src/server/invoices/invoice-review.ts",
      // Only `invoice-parties`: looks for the two parties in a file from QUiCK, and gives back whether
      // that is the invoice, never the details.
      "src/server/quick/find-invoice.ts",
      // Checks for an admin first, and gives back only how many orders are open.
      "src/server/users/person-overview.ts",
    ]);
  });

  it("is the only one to read a base salary from a payslip", () => {
    const readers = files.filter(({ source }) => /payslips\/base-salary"/.test(source));
    expect(readers.map(({ file }) => file)).toEqual(["src/server/salaries/payslip-salaries.ts"]);
    const importers = files.filter(({ source }) =>
      /import\s+(?!type)[^;]*from\s+"(@\/src\/server\/salaries|\.)\/payslip-salaries"/.test(source),
    );
    expect(importers.map(({ file }) => file)).toEqual([
      "app/admin/rates/client-billing-actions.ts",
    ]);
    const index = files.find(({ file }) => file === "src/server/payslips/index.ts")!.source;
    expect(index).not.toContain("base-salary");
  });
});
