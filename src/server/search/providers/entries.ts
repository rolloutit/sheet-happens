/*
 * Logged time and declared months. Everyone finds their own; an admin finds all, and also by the
 * reason written when an admin corrected one.
 */
import { formatDateRangeLabel } from "@/src/lib/formatting";
import { formatDateOnly } from "@/src/server/time-tracking";

import { findInFiles } from "../files/find-in-files";
import { sharedFilter, withParams } from "../links";
import { findTimeEntries, type FoundTimeEntries } from "../time-entries";
import type {
  ListSearchProvider,
  QuerySearchProvider,
  RankedDocument,
  SearchContext,
} from "../types";
import { monthLabel, monthWords, typeWords } from "../words";
import { adminOnly, liveMember } from "./directory";

export const ownTimeEntries: QuerySearchProvider = {
  type: "my-time-entry",
  isAvailable: () => true,
  async find({ viewer, query, limit, ...context }, db) {
    const scope = { memberId: viewer.memberId };
    const { total, found } = await findTimeEntries(db, { scope, query, limit });

    return {
      total,
      ranked: found.map((entry) =>
        toRanked(entry, context, {
          details: [entry.projectName],
          href: withParams("/time", { view: "days", day: entry.lastDate }),
        }),
      ),
    };
  },
};

export const timeEntries: QuerySearchProvider = {
  type: "time-entry",
  isAvailable: adminOnly,
  async find({ query, limit, ...context }, db) {
    const members = await db.member.findMany({
      where: liveMember,
      select: { id: true, displayName: true, firstName: true, lastName: true, email: true },
    });
    const names = new Map(members.map(({ id, displayName }) => [id, displayName]));
    const everyone = members.map(({ id, displayName, firstName, lastName, email }) => ({
      id,
      // Without its domain, which everybody shares: "rollout" would find every entry there is.
      names: [displayName, firstName, lastName, email.split("@")[0]!],
    }));
    const { total, found } = await findTimeEntries(db, { scope: { everyone }, query, limit });

    return {
      total,
      ranked: found.map((entry) =>
        toRanked(entry, context, {
          details: [names.get(entry.memberId) ?? "", entry.projectName],
          href: withParams("/admin/reports", {
            period: "day",
            anchor: entry.lastDate,
            member: entry.memberId,
          }),
        }),
      ),
    };
  },
};

/** "Code review", and below it "Atlas · 12× · last on 18 December". */
function toRanked(
  entry: FoundTimeEntries,
  { locale, t }: Pick<SearchContext, "locale" | "t">,
  { details, href }: { details: string[]; href: string },
): RankedDocument {
  const { count, lastDate, score, inReason } = entry;
  const date = formatDateRangeLabel(lastDate, lastDate, locale);

  return {
    score,
    hint: inReason ? t("AppShell.command.found.correctionReason") : undefined,
    document: {
      id: [entry.memberId, entry.projectId, entry.description].join(":"),
      title: entry.description || t("AppShell.command.noDescription"),
      subtitle: [
        ...details,
        ...(count > 1 ? [`${count}×`, t("AppShell.command.lastOn", { date })] : [date]),
      ].join(" · "),
      href,
      date: lastDate,
    },
  };
}

const declarationSelect = {
  id: true,
  memberId: true,
  periodStart: true,
  note: true,
  proofDocumentId: true,
  project: { select: { name: true, slug: true } },
} as const;

export const ownDeclaredHours: ListSearchProvider = {
  type: "my-declared-hours",
  isAvailable: () => true,
  async load({ viewer, locale, t, query }, db) {
    const [declarations, inFile] = await Promise.all([
      db.monthlyHourDeclaration.findMany({
        where: { memberId: viewer.memberId },
        select: declarationSelect,
      }),
      findInFiles(db, { query, t }, { type: "HOURS_PROOF", whose: { memberId: viewer.memberId } }),
    ]);

    return declarations.map(({ id, periodStart, note, project, proofDocumentId }) => {
      const date = formatDateOnly(periodStart);

      return {
        id,
        title: monthLabel(date, locale),
        subtitle: project.name,
        href: withParams("/time", { view: "weeks", day: date }),
        words: [project.slug, typeWords.declaredHours, ...monthWords(periodStart)],
        notes: [{ text: note, hint: t("AppShell.command.found.note") }, inFile(proofDocumentId)],
        date,
      };
    });
  },
};

export const declaredHours: ListSearchProvider = {
  type: "declared-hours",
  isAvailable: adminOnly,
  async load({ locale, t, query }, db) {
    const [declarations, inFile] = await Promise.all([
      db.monthlyHourDeclaration.findMany({
        where: { member: liveMember },
        select: {
          ...declarationSelect,
          adminModificationReason: true,
          member: { select: { displayName: true, email: true } },
        },
      }),
      findInFiles(db, { query, t }, { type: "HOURS_PROOF", whose: "everyone" }),
    ]);

    return declarations.map(({ id, memberId, periodStart, note, project, member, ...record }) => {
      const date = formatDateOnly(periodStart);

      return {
        id,
        title: member.displayName,
        subtitle: [monthLabel(date, locale), project.name].join(" · "),
        href: withParams("/admin/declared-hours", { month: date }),
        words: [member.email, project.slug, typeWords.declaredHours, ...monthWords(periodStart)],
        notes: [
          { text: note, hint: t("AppShell.command.found.note") },
          {
            text: record.adminModificationReason,
            hint: t("AppShell.command.found.correctionReason"),
          },
          inFile(record.proofDocumentId),
        ],
        date,
        memberId,
        month: date,
      };
    });
  },
  // That page shows one month of everyone.
  moreHref(matches) {
    const month = sharedFilter(matches)?.month;
    return month ? withParams("/admin/declared-hours", { month }) : null;
  },
};
