// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/** The margin of one employee gives away both their salary and their client rate. */
const root = path.resolve(import.meta.dirname, "../../..");
const files = ["app", "src"]
  .flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" }).map((file) =>
      path.join(dir, file),
    ),
  )
  .filter((file) => /\.tsx?$/.test(file) && !/\.(test|spec|stories)\.tsx?$/.test(file))
  .map((file) => ({ file, source: readFileSync(path.join(root, file), "utf8") }));

describe("who can reach the margin", () => {
  it("is called from its own admin page only", () => {
    const callers = files.filter(({ source }) =>
      [...source.matchAll(/import\s+(type\s+)?([^;]*?)from\s+"@\/src\/server\/margin[^"]*"/g)].some(
        ([, typeOnly]) => !typeOnly,
      ),
    );
    expect(callers.map(({ file }) => file).sort()).toEqual([
      "app/admin/reports/margin/actions.ts",
      "app/admin/reports/margin/page.tsx",
    ]);
    for (const { source } of callers) {
      expect(source).toMatch(/await requireAdminAppMember(ForAction)?\(/);
    }
  });
});
