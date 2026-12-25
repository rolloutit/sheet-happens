// @vitest-environment node
/**
 * The database's half of the search, on a real Postgres: `fold_text` against `foldForSearch`, and
 * the time entry query against `scoreMatch`, whose rules it repeats in SQL.
 *
 * Runs with `pnpm test:db` against the e2e database, and is skipped by plain `pnpm test`.
 */
import { afterAll, describe, expect, it } from "vitest";

import { scoreMatch } from "@/src/lib/search-match";
import { foldForSearch } from "@/src/lib/text-search";
import { foldCases } from "@/src/lib/text-search.cases";
import { prisma } from "@/src/server/db/client";

import { NOTE_WEIGHT } from "./rank";
import { findTimeEntries } from "./time-entries";
import { monthWords } from "./words";

const DESCRIPTIONS = [
  "Árajánlat egyeztetés",
  "  árajánlat EGYEZTETÉS ",
  "- Projektet lezárni",
  "foo_bar kód",
  "",
  "Projekt",
  "Weboldal-karbantartás",
  "100% done (x|y) \\d",
  "Łódź ø",
];
const QUERIES = [
  ["review", "review code", "code review", "atlas", "atlas review", "sprint planning"],
  ["arajanlat", "árajánlatot", "egyeztetés árajánlat", "projektet", "projektje", "oldal"],
  ["december", "decemberi review", "2025-03", "márciusi", "2025 dokumentáció", "march"],
  ["elírás", "elirast atlas", "dora", "kovacs testing", "karbantartást"],
  ["bar", "ba", "q", "%", "x|y", "\\d", "łódź", "review review", "secret"],
].flat();

describe.runIf(process.env.RUN_DB_TESTS === "1")("search in Postgres", () => {
  afterAll(() => prisma.$disconnect());

  it("folds text as the app does", async () => {
    for (const [text, folded] of foldCases) {
      const [row] = await prisma.$queryRaw<
        { folded: string }[]
      >`SELECT fold_text(${text}) AS folded`;
      expect(row?.folded, text).toBe(folded);
    }
  });

  it("finds, counts and ranks time entries as the app's own matcher does", async () => {
    const rolledBack = new Error("Nothing of this stays in the database.");
    const run = prisma.$transaction(
      async (tx) => {
        const [sample, members] = await Promise.all([
          tx.timeEntry.findMany({ where: { deletedAt: null }, take: 40, orderBy: { id: "asc" } }),
          tx.member.findMany({ select: { id: true, displayName: true, email: true } }),
        ]);
        await tx.timeEntry.createMany({
          data: [...DESCRIPTIONS, "deleted secret"].map((description, index) => ({
            memberId: sample[index]!.memberId,
            projectId: sample[index]!.projectId,
            projectAssignmentId: sample[index]!.projectAssignmentId,
            localDate: sample[index]!.localDate,
            timezone: "Europe/Budapest",
            durationMinutes: 30,
            source: "FORM" as const,
            description,
            adminModificationReason: index % 3 === 1 ? "Elírás javítása" : null,
            deletedAt: description.startsWith("deleted") ? new Date() : null,
          })),
        });
        const entries = await tx.timeEntry.findMany({
          where: { deletedAt: null, source: { not: "DECLARED" } },
          include: { project: true },
        });
        const names = new Map(members.map((member) => [member.id, [member.displayName]]));
        const everyone = members.map(({ id }) => ({ id, names: names.get(id)! }));

        for (const scope of [{ everyone }, { memberId: sample[0]!.memberId }]) {
          for (const query of QUERIES) {
            const expected: Record<string, { count: number; score: number }> = {};

            for (const entry of entries) {
              if ("memberId" in scope && entry.memberId !== scope.memberId) continue;
              const item = {
                label: entry.description,
                keywords: [
                  entry.project.name,
                  entry.project.slug,
                  ...monthWords(entry.localDate),
                  ...("everyone" in scope ? names.get(entry.memberId)! : []),
                ],
              };
              const withReason = {
                ...item,
                keywords: [...item.keywords, entry.adminModificationReason ?? ""],
              };
              const score =
                scoreMatch(item, query) ||
                ("everyone" in scope ? scoreMatch(withReason, query) * NOTE_WEIGHT : 0);
              if (score === 0) continue;

              const group = (expected[keyOf(entry)] ??= { count: 0, score: 0 });
              group.count += 1;
              group.score = Math.max(group.score, score);
            }

            const { total, found } = await findTimeEntries(tx, { scope, query, limit: 10_000 });
            const rounded = (score: number) => Math.round(score * 1e6);
            const actual = Object.fromEntries(
              found.map((entry) => [keyOf(entry), [entry.count, rounded(entry.score)]]),
            );
            expect(actual, query).toEqual(
              Object.fromEntries(
                Object.entries(expected).map(([key, { count, score }]) => [
                  key,
                  [count, rounded(score)],
                ]),
              ),
            );
            expect(total, query).toBe(found.length);
          }
        }

        throw rolledBack;
      },
      { timeout: 60_000 },
    );

    await expect(run).rejects.toBe(rolledBack);
  }, 60_000);
});

function keyOf(entry: { memberId: string; projectId: string; description: string }) {
  const description = foldForSearch(entry.description).folded.trim();
  return [entry.memberId, entry.projectId, description].join("|");
}
