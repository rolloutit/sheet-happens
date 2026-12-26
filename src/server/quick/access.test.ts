// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/** A preview shows everybody's salary and what every contractor is paid. */
const root = path.resolve(import.meta.dirname, "../../..");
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

describe("who can reach QUiCK", () => {
  it("is called from its own admin pages only", () => {
    const callers = files.filter(({ source }) =>
      [...source.matchAll(/import\s+(type\s+)?([^;]*?)from\s+"@\/src\/server\/quick[^"]*"/g)].some(
        ([, typeOnly]) => !typeOnly,
      ),
    );
    expect(callers.map(({ file }) => file).sort()).toEqual([
      "app/admin/reports/quick/actions.ts",
      "app/admin/reports/quick/invoices/page.tsx",
      "app/admin/reports/quick/page.tsx",
      "app/admin/reports/quick/pairing/page.tsx",
      "app/admin/reports/quick/payslips/page.tsx",
      // Asks who the business of one contractor is, for their order.
      "src/server/contracts/details.ts",
      // Only asks which cost type the rest of a salary goes to, and is admin only itself.
      "src/server/margin/margin.ts",
      // Runs the queue, and gets nothing back but how many were sent.
      "src/server/notifications/dispatcher.ts",
      // Puts an accepted invoice in the queue.
      "src/server/timesheets/admin-review.ts",
    ]);
    const importsOf = (name: string) =>
      files.find(({ file }) => file === name)!.source.match(/"@\/src\/server\/quick[^"]*"/g);
    expect(importsOf("src/server/margin/margin.ts")).toEqual(['"@/src/server/quick/rest-targets"']);
    expect(importsOf("src/server/contracts/details.ts")).toContain('"@/src/server/quick/partners"');
    for (const file of [
      "src/server/notifications/dispatcher.ts",
      "src/server/timesheets/admin-review.ts",
    ]) {
      expect(importsOf(file)).toEqual(['"@/src/server/quick/sends"']);
    }
    for (const { source } of callers.filter(({ file }) => file.startsWith("app/"))) {
      expect(source).toMatch(/await requireAdminAppMember(ForAction)?\(/);
    }
  });

  it("writes there from the queue only", () => {
    const own = files.filter(({ file }) => file.startsWith("src/server/quick/"));
    const named = (pattern: RegExp) =>
      own.filter(({ source }) => pattern.test(source)).map(({ file }) => path.basename(file));
    expect(named(/method: "(?!GET")/)).toEqual(["files.ts", "writer.ts"]);
    // Asking for the link of a file is a POST there too, and the only one in that file.
    const { source: reader } = own.find(({ file }) => file.endsWith("/files.ts"))!;
    expect(reader.match(/method: "POST"/g)).toHaveLength(1);
    expect(reader.match(/baseUrl}\$?\{?\w+/g)).toEqual(["baseUrl}${LINKS_PATH"]);
    expect(reader).toContain('LINKS_PATH = "/1/artifacts/expense/"');
    const importing = (name: string) =>
      named(new RegExp(`import (?!type)[^;]*from "\\./${name}"`)).sort();
    expect(importing("writer")).toEqual(["invoices.ts", "payslips.ts", "sends.ts"]);
    expect(importing("invoices")).toEqual(["sends.ts"]);
    expect(importing("payslips")).toEqual(["sends.ts"]);
    // The dispatcher runs the queue, and nobody else. A page or an action can only add to it.
    expect(
      files
        .filter(({ source }) => /\bprocessQuickSends\b/.test(source))
        .map(({ file }) => file)
        .sort(),
    ).toEqual(["src/server/notifications/dispatcher.ts", "src/server/quick/sends.ts"]);
    const index = own.find(({ file }) => file.endsWith("/index.ts"))!.source;
    expect(index.match(/^export .* from "\.\/sends";$/gm)).toEqual([
      'export { requestInvoiceSend } from "./sends";',
    ]);
  });

  it("is the only one to read a gross salary from a payslip", () => {
    const readers = files.filter(({ source }) => /payslips\/gross-salary"/.test(source));
    expect(readers.map(({ file }) => file)).toEqual(["src/server/quick/payslip-approval.ts"]);
    const index = files.find(({ file }) => file === "src/server/payslips/index.ts")!.source;
    expect(index).not.toContain("gross-salary");
  });

  it("keeps the tables and the token in this module", () => {
    const inside =
      /\bquick(CostType|ProjectPairing|MemberPairing|Settings|Send|Payslip\w+)\s*\.|\bquick_(cost_types|\w+_pairings|settings|sends|payslip_\w+)\b|QUICK_API_TOKEN/;
    expect(
      files
        .filter(({ file, source }) => !file.startsWith("src/server/quick/") && inside.test(source))
        .map(({ file }) => file),
    ).toEqual([
      // Takes the approval back when another file replaces the payslip.
      "src/server/payslips/payslips.ts",
      // Deletes the pairing of the person.
      "src/server/users/anonymize-contracts.ts",
    ]);
  });
});
