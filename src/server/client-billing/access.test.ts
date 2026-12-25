// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * What a client pays is a secret from the very person it is paid for. One forgotten `include` in a
 * member page or an agent tool would give it away, and no type error would say so. These tests read
 * the source instead: only this module may touch the tables, and only admin code may call it.
 */
const root = path.resolve(import.meta.dirname, "../../..");
const moduleDir = path.join("src", "server", "client-billing");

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
      !file.includes(path.join("db", "generated")) &&
      !file.startsWith(moduleDir),
  )
  .map((file) => ({ file, source: readFileSync(path.join(root, file), "utf8") }));

/** The Prisma models, the relations that lead to them, and the raw table names. */
const tableAccess =
  /\bclientRatePeriod\s*\.|\bprojectFee\s*\.|\b(clientRates|fees)\s*:\s*(true\b|\{)|\bclient_rate_periods\b|\bproject_fees\b/;

/** Imports that exist at runtime. A type import carries no data. */
const importsModule = (source: string) =>
  [
    ...source.matchAll(/import\s+(type\s+)?([^;]*?)from\s+"@\/src\/server\/client-billing[^"]*"/g),
  ].some(([, typeOnly]) => !typeOnly);

describe("who can reach client rates", () => {
  it("finds the source it is meant to read", () => {
    expect(files.length).toBeGreaterThan(300);
    expect(tableAccess.test("tx.clientRatePeriod.findMany()")).toBe(true);
    expect(tableAccess.test("select: { clientRates: { select: {} } }")).toBe(true);
    expect(importsModule('import { changePay } from "@/src/server/client-billing";')).toBe(true);
    expect(importsModule('import type { X } from "@/src/server/client-billing";')).toBe(false);
  });

  it("keeps the tables inside this module", () => {
    expect(files.filter(({ source }) => tableAccess.test(source)).map(({ file }) => file)).toEqual(
      [],
    );
  });

  it("is called from admin code only", () => {
    // A new name here needs a reason, and an admin check in front of every call.
    expect(
      files
        .filter(({ source }) => importsModule(source))
        .map(({ file }) => file)
        .sort(),
    ).toEqual([
      "app/admin/projects/actions.ts",
      "app/admin/rates/client-billing-actions.ts",
      "app/admin/rates/client-billing-errors.ts",
      "app/admin/rates/page.tsx",
      "app/admin/reports/margin/page.tsx",
      "app/admin/reports/revenue/page.tsx",
      "app/dashboard/page.tsx",
      // Has an access test of its own.
      "src/server/margin/margin.ts",
    ]);
  });

  it("asks for it on the dashboard only when the viewer is an admin", () => {
    const dashboard = files.find(({ file }) => file === "app/dashboard/page.tsx")!.source;
    expect(dashboard.match(/getMissingClientRateSummary\(/g)).toHaveLength(1);
    expect(dashboard).toMatch(
      /dashboard\.kind === "admin"\s*\?\s*await getMissingClientRateSummary\(/,
    );
  });
});
