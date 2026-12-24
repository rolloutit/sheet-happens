import { personHref, personLinks } from "@/src/lib/person-links";
import { prisma } from "@/src/server/db/client";

import { withParams } from "./links";
import {
  adminOnly,
  findablePerson,
  findableProject,
  isArchivedMember,
} from "./providers/directory";
import { loadRecords } from "./records";
import { toResultItem } from "./search";
import type {
  InsideLink,
  InsideRecord,
  OpenableRecord,
  SearchContext,
  SearchDb,
  SearchResultGroup,
} from "./types";

/** `active` is the assignment's: somebody may have left a project that goes on. */
type Assigned = { id: string; active: boolean };

/**
 * What belongs to a person or a project: the pages that show only them, and who works on what.
 *
 * Admins only, like the rows it opens from. For everybody else, and for a record that is gone, there
 * is nothing inside.
 */
export async function lookInside(
  { record, ...context }: SearchContext & { record: OpenableRecord },
  db: SearchDb = prisma,
): Promise<InsideRecord> {
  if (!adminOnly(context.viewer)) return { links: [], groups: [] };

  return record.type === "person"
    ? lookInsidePerson(record.id, context, db)
    : lookInsideProject(record.id, context, db);
}

async function lookInsidePerson(
  id: string,
  context: SearchContext,
  db: SearchDb,
): Promise<InsideRecord> {
  const member = await db.member.findFirst({
    where: { id, ...findablePerson },
    select: {
      status: true,
      deletedAt: true,
      currentProfile: true,
      // Whoever changed profile keeps the paperwork of the old one.
      payslips: { take: 1, select: { id: true } },
      timesheets: { take: 1, select: { id: true } },
      projectAssignments: { select: { active: true, projectId: true } },
    },
  });
  if (!member) return { links: [], groups: [] };

  const isArchived = isArchivedMember(member);
  const isEmployee = member.currentProfile === "EMPLOYEE";
  const links: (InsideLink | false)[] = [
    { kind: "overview", href: personHref(id) },
    // The edit drawer, the rates and the leave page do not know an archived member.
    !isArchived && { kind: "edit", href: personLinks.edit(id) },
    !isArchived && { kind: "rates", href: personLinks.rates(id) },
    (isEmployee || member.payslips.length > 0) && {
      kind: "payslips",
      href: personLinks.payslips(id),
    },
    (!isEmployee || member.timesheets.length > 0) && {
      kind: "timesheets",
      href: personLinks.timesheets(id),
    },
    // The leave page lists employees only.
    isEmployee && !isArchived && { kind: "leave", href: personLinks.leave(id) },
    // It opens on the current month; the overview leads to the last one an archived member worked in.
    !isArchived && { kind: "report", href: personLinks.report(id) },
  ];

  return {
    links: links.filter((link) => link !== false),
    groups: await assignedGroup(
      "project",
      member.projectAssignments.map(({ projectId, active }) => ({
        id: projectId,
        // Archiving leaves the assignments as they were, but nobody works on them any more.
        active: active && !isArchived,
      })),
      context,
      db,
    ),
  };
}

async function lookInsideProject(
  id: string,
  context: SearchContext,
  db: SearchDb,
): Promise<InsideRecord> {
  const project = await db.project.findFirst({
    where: { id, ...findableProject },
    select: { assignments: { select: { active: true, memberId: true } } },
  });
  if (!project) return { links: [], groups: [] };

  return {
    links: [
      { kind: "details", href: withParams("/admin/projects", { project: id }) },
      { kind: "report", href: withParams("/admin/reports", { period: "month", project: id }) },
    ],
    groups: await assignedGroup(
      "person",
      project.assignments.map(({ memberId, active }) => ({ id: memberId, active })),
      context,
      db,
    ),
  };
}

/** The same rows a search shows, all of them, with the assignments that have ended last. */
async function assignedGroup(
  type: OpenableRecord["type"],
  assigned: readonly Assigned[],
  context: SearchContext,
  db: SearchDb,
): Promise<SearchResultGroup[]> {
  if (assigned.length === 0) return [];

  const active = new Set(assigned.filter((entry) => entry.active).map((entry) => entry.id));
  const ids = new Set(assigned.map((entry) => entry.id));
  const rows = (await loadRecords(type, context, db))
    .filter((document) => ids.has(document.id))
    .map((document) => ({ document, dormant: document.dormant || !active.has(document.id) }))
    .sort(
      (a, b) =>
        Number(a.dormant) - Number(b.dormant) ||
        a.document.title.localeCompare(b.document.title, context.locale),
    );
  if (rows.length === 0) return [];

  const items = rows.map(({ document, dormant }) =>
    toResultItem({
      ...document,
      badge:
        document.badge ?? (dormant ? context.t("AppShell.command.badges.inactive") : undefined),
    }),
  );
  return [{ type, total: items.length, items, moreHref: null }];
}
