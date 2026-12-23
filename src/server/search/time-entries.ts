import {
  EXACT_LABEL_BONUS,
  MIN_INSIDE_LENGTH,
  SCORE,
  matchKeyword,
  toSearchWords,
  withoutEnding,
} from "@/src/lib/search-match";
import { Prisma } from "@/src/server/db/generated/client";
import { formatDateOnly, getMonthStartsInRange } from "@/src/server/time-tracking";

import { NOTE_WEIGHT } from "./rank";
import type { SearchDb } from "./types";
import { monthWords } from "./words";

export type FoundTimeEntries = {
  memberId: string;
  projectId: string;
  projectName: string;
  /** As written the last time. Entries that differ only in case and accents are one row. */
  description: string;
  count: number;
  lastDate: string;
  score: number;
  /** Nothing but the reason of an admin's correction matched. */
  inReason: boolean;
};

type Row = {
  member_id: string;
  project_id: string;
  description: string;
  count: number;
  last_date: Date;
  score: number;
  in_reason: boolean;
  total: number;
};

/** Something an entry is known by besides its text, with the folded words it is found under. */
type Known<Id> = { id: Id; words: string[] };

const known = <Id>(id: Id, names: (string | null)[]): Known<Id> => ({
  id,
  words: names.flatMap((name) => toSearchWords(name ?? "")),
});

/**
 * Time entries whose description, project, month or, for an admin, member and correction reason
 * match every word of the query, one row per repeated entry.
 *
 * The rules and numbers are `scoreMatch`'s, in SQL, because this table only grows. Projects, months
 * and members are few: their words are matched here and reach the query as ids.
 *
 * `scope` is the boundary. A member's own id binds every query below; only `"everyone"`, for an
 * admin, reads other people's entries and the correction reasons.
 */
export async function findTimeEntries(
  db: SearchDb,
  {
    scope,
    query,
    limit,
  }: {
    scope: { memberId: string } | { everyone: readonly { id: string; names: string[] }[] };
    query: string;
    limit: number;
  },
): Promise<{ total: number; found: FoundTimeEntries[] }> {
  const typed = [...new Set(toSearchWords(query))];
  const everyone = "everyone" in scope;
  const memberId = everyone ? undefined : scope.memberId;
  // A declared month is found by its declaration; the entry behind it only repeats the note.
  const where = { memberId, deletedAt: null, source: { not: "DECLARED" as const } };

  const [projects, range] = await Promise.all([
    db.project.findMany({
      where: { timeEntries: { some: where } },
      select: { id: true, name: true, slug: true },
    }),
    db.timeEntry.aggregate({ where, _min: { localDate: true }, _max: { localDate: true } }),
  ]);
  const { _min: first, _max: last } = range;
  if (typed.length === 0 || !first.localDate || !last.localDate) return { total: 0, found: [] };

  const knownProjects = projects.map(({ id, name, slug }) => known(id, [name, slug]));
  const knownMonths = getMonthStartsInRange(first.localDate, last.localDate).map((month) =>
    known(formatDateOnly(month), monthWords(month)),
  );
  const knownMembers = everyone ? scope.everyone.map(({ id, names }) => known(id, names)) : [];

  const words = typed.map((word) => {
    /** The entry is known by a project, month or member that matches the word this way. */
    const isKnown = (how: "start" | "ending") => {
      const ids = <Id>(candidates: Known<Id>[]) =>
        candidates.filter(({ words }) => matchKeyword(word, words) === how).map(({ id }) => id);
      const [projectIds, months, memberIds] = [
        ids(knownProjects),
        ids(knownMonths),
        ids(knownMembers),
      ];

      return anyOf([
        projectIds.length > 0 && Prisma.sql`project_id = ANY(${projectIds}::uuid[])`,
        months.length > 0 &&
          Prisma.sql`local_date - extract(day FROM local_date)::int + 1 = ANY(${months}::date[])`,
        memberIds.length > 0 && Prisma.sql`member_id = ANY(${memberIds}::uuid[])`,
      ]);
    };

    // A word holds letters and digits only, so nothing in it means anything to LIKE or a regex.
    const stems = withoutEnding(word).join("|");
    const starts = (text: Prisma.Sql) => Prisma.sql`${text} ~ ${`(^|[^[:alnum:]])${word}`}`;
    const ends = (text: Prisma.Sql) =>
      stems
        ? Prisma.sql`${text} ~ ${`(^|[^[:alnum:]])(${stems})($|[^[:alnum:]])`}`
        : Prisma.sql`false`;
    const inside = (text: Prisma.Sql) =>
      word.length >= MIN_INSIDE_LENGTH
        ? Prisma.sql`${text} LIKE ${`%${word}%`}`
        : Prisma.sql`false`;

    const onRow = Prisma.sql`CASE
      WHEN folded ~ ${`^[^[:alnum:]]*${word}`} THEN ${SCORE.labelStart}::float8
      WHEN ${starts(Prisma.sql`folded`)} THEN ${SCORE.labelWord}::float8
      WHEN ${isKnown("start")} THEN ${SCORE.keyword}::float8
      WHEN ${ends(Prisma.sql`folded`)} THEN ${SCORE.labelEnding}::float8
      WHEN ${isKnown("ending")} THEN ${SCORE.keywordEnding}::float8
      WHEN ${inside(Prisma.sql`folded`)} THEN ${SCORE.labelInside}::float8
      ELSE 0 END`;
    const inReason = Prisma.sql`CASE
      WHEN ${starts(Prisma.sql`reason`)} THEN ${SCORE.keyword}::float8
      WHEN ${ends(Prisma.sql`reason`)} THEN ${SCORE.keywordEnding}::float8
      ELSE 0 END`;

    const description = Prisma.sql`fold_text(description)`;
    const reason = Prisma.sql`fold_text(admin_modification_reason)`;
    return {
      scores: Prisma.sql`(${onRow}, ${everyone ? inReason : Prisma.sql`0::float8`})`,
      // Narrows the scan, through the index where the text decides. The scores have the last word.
      matches: anyOf([
        word.length >= MIN_INSIDE_LENGTH ? inside(description) : starts(description),
        stems !== "" && ends(description),
        isKnown("start"),
        isKnown("ending"),
        everyone && starts(reason),
        everyone && stems !== "" && ends(reason),
      ]),
    };
  });

  const visible = everyone
    ? Prisma.sql`member_id = ANY(${scope.everyone.map(({ id }) => id)}::uuid[])`
    : Prisma.sql`member_id = ${memberId}::uuid`;

  const rows = await db.$queryRaw<Row[]>`
    WITH entry AS (
      SELECT member_id, project_id, local_date, created_at, description,
        btrim(fold_text(description)) AS folded,
        fold_text(coalesce(admin_modification_reason, '')) AS reason
      FROM time_entries
      WHERE deleted_at IS NULL AND source <> 'declared' AND ${visible}
        AND ${Prisma.join(
          words.map(({ matches }) => matches),
          " AND ",
        )}
    ), scored AS (
      SELECT entry.*, score.on_row, score.with_reason
      FROM entry CROSS JOIN LATERAL (
        SELECT
          CASE WHEN min(on_row) > 0 THEN avg(on_row) ELSE 0 END AS on_row,
          CASE WHEN min(greatest(on_row, in_reason)) > 0
            THEN avg(greatest(on_row, in_reason)) * ${NOTE_WEIGHT}::float8 ELSE 0 END AS with_reason
        FROM (VALUES ${Prisma.join(words.map(({ scores }) => scores))}) AS word (on_row, in_reason)
      ) AS score
    )
    SELECT member_id, project_id,
      (array_agg(description ORDER BY local_date DESC, created_at DESC))[1] AS description,
      count(*)::int AS count,
      max(local_date) AS last_date,
      max(CASE WHEN on_row > 0 THEN on_row ELSE with_reason END)
        + CASE WHEN btrim(regexp_replace(folded, '[^[:alnum:]]+', ' ', 'g')) = ${typed.join(" ")}
            THEN ${EXACT_LABEL_BONUS}::float8 ELSE 0 END AS score,
      bool_and(on_row = 0) AS in_reason,
      (count(*) OVER ())::int AS total
    FROM scored
    WHERE on_row > 0 OR with_reason > 0
    GROUP BY member_id, project_id, folded
    ORDER BY score DESC, last_date DESC, folded, member_id, project_id
    LIMIT ${limit}`;

  const projectNames = new Map(projects.map(({ id, name }) => [id, name]));
  return {
    total: rows[0]?.total ?? 0,
    found: rows.map((row) => ({
      memberId: row.member_id,
      projectId: row.project_id,
      projectName: projectNames.get(row.project_id) ?? "",
      description: row.description.trim(),
      count: row.count,
      lastDate: formatDateOnly(row.last_date),
      score: row.score,
      inReason: row.in_reason,
    })),
  };
}

function anyOf(conditions: (Prisma.Sql | false)[]): Prisma.Sql {
  const present = conditions.filter((condition) => condition !== false);
  return present.length > 0 ? Prisma.sql`(${Prisma.join(present, " OR ")})` : Prisma.sql`false`;
}
