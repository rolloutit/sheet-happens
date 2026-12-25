// @vitest-environment node
/**
 * Who finds a person that was archived, on a real Postgres. Runs with `pnpm test:db`, and leaves
 * nothing behind.
 */
import { afterAll, describe, expect, it } from "vitest";

import { prisma } from "@/src/server/db/client";

import { rolledBack, type Tx } from "./files/db-test-support";
import { lookInside } from "./inside";
import { findRecords } from "./records";
import { searchData } from "./search";
import type { SearchViewer } from "./types";

const t = (key: string) => key;

function addArchived(tx: Tx, email: string, anonymizedAt: Date | null = null) {
  const deletedAt = new Date("2026-06-01T10:00:00.000Z");
  return tx.member.create({
    data: {
      ...{ email, displayName: "Zsuzsánna Rég", firstName: "Zsuzsánna", lastName: "Rég" },
      ...{ role: "MEMBER", currentProfile: "CONTRACTOR", status: "DELETED" },
      ...{ deletedAt, inactivatedAt: deletedAt, anonymizedAt },
      ...{ timezone: "Europe/Budapest", locale: "hu-HU" },
    },
  });
}

describe.runIf(process.env.RUN_DB_TESTS === "1")("archived people in Postgres", () => {
  afterAll(() => prisma.$disconnect());

  it("are found by admins only, and not once they are anonymized", async () => {
    await rolledBack(async (tx) => {
      const others = await tx.member.findMany({ where: { deletedAt: null } });
      const archived = await addArchived(tx, "archived-search@example.com");
      const anonymized = await addArchived(tx, "anonymized-search@example.com", new Date());

      const ask = async (viewer: SearchViewer) => {
        const context = { viewer, locale: "en" as const, t };
        const people = [archived, anonymized].map(({ id }) => ({ type: "person" as const, id }));
        return {
          found: (await searchData({ ...context, query: "zsuzsanna reg" }, { db: tx })).flatMap(
            ({ type, items }) => items.map(({ id, badge }) => ({ type, id, badge })),
          ),
          byId: (await findRecords({ ...context, records: people }, tx)).map(({ id }) => id),
          inside: await Promise.all(
            people.map(
              async (record) => (await lookInside({ ...context, record }, tx)).links.length,
            ),
          ),
        };
      };

      expect(others.length).toBeGreaterThan(3);
      for (const { id: memberId, currentProfile: profile } of others) {
        expect(await ask({ memberId, profile, isAdmin: false })).toEqual({
          ...{ found: [], byId: [], inside: [0, 0] },
        });
      }

      const badge = "AppShell.command.badges.archived";
      expect(
        await ask({ memberId: others[0]!.id, profile: others[0]!.currentProfile, isAdmin: true }),
      ).toEqual({
        found: [{ type: "person", id: archived.id, badge }],
        byId: [archived.id],
        inside: [2, 0],
      });
    });
  });
});
