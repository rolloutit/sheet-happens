/* People, projects and what connects them. Admins only. */
import { personHref } from "@/src/lib/person-links";
import type { Prisma } from "@/src/server/db/generated/client";

import { listFinds, withParams } from "../links";
import type { SearchContext, SearchProvider, SearchViewer } from "../types";
import { typeWords } from "../words";

export const adminOnly = (viewer: SearchViewer) => viewer.isAdmin;

/**
 * Whoever has a page about them, archived people included. An anonymized one has none, and neither
 * their name nor what they left behind may find them.
 */
export const findablePerson = { anonymizedAt: null } satisfies Prisma.MemberWhereInput;

/**
 * "Deleted" is what the people page calls archived. The pages of rates, leave and the like do not
 * list such a member, so only the person row finds them; their page leads on to the rest.
 */
export const liveMember = {
  deletedAt: null,
  status: { not: "DELETED" },
} satisfies Prisma.MemberWhereInput;

/** Archiving a project also sets its `deletedAt`; one with only that mark is really gone. */
export const findableProject = {
  OR: [{ deletedAt: null }, { status: "ARCHIVED" }],
} satisfies Prisma.ProjectWhereInput;

/** The people page's own rule for "archived". */
export const isArchivedMember = (member: { status: string; deletedAt: Date | null }) =>
  member.deletedAt !== null || member.status === "DELETED";

export const people: SearchProvider = {
  type: "person",
  isAvailable: adminOnly,
  async load({ t }, db) {
    const members = await db.member.findMany({
      where: findablePerson,
      select: {
        id: true,
        displayName: true,
        firstName: true,
        lastName: true,
        email: true,
        status: true,
        deletedAt: true,
        // The ones a rejected timesheet opened repeat its reason, which finds the timesheet.
        timeReopenings: { where: { source: "ADMIN" }, select: { reason: true } },
        profilePeriods: { where: { reason: { not: null } }, select: { reason: true } },
      },
    });

    return members.map((member) => ({
      id: member.id,
      title: member.displayName,
      subtitle: member.email,
      badge: isArchivedMember(member)
        ? t("AppShell.command.badges.archived")
        : memberBadge(member.status, t),
      dormant: isArchivedMember(member) || member.status === "INACTIVE",
      href: personHref(member.id),
      words: [member.firstName, member.lastName],
      notes: [
        ...member.timeReopenings.map(({ reason }) => ({
          text: reason,
          hint: t("AppShell.command.found.reopeningReason"),
        })),
        ...member.profilePeriods.map(({ reason }) => ({
          text: reason,
          hint: t("AppShell.command.found.profileChangeReason"),
        })),
      ],
    }));
  },
  moreHref: (matches, query) =>
    listFinds(matches, query, ({ title, subtitle }) => `${title}\n${subtitle}`)
      ? withParams("/admin/people", { q: query.trim() })
      : null,
};

export const projects: SearchProvider = {
  type: "project",
  isAvailable: adminOnly,
  async load({ t }, db) {
    const records = await db.project.findMany({
      where: findableProject,
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        notes: true,
        groupProjects: {
          where: { projectGroup: { deletedAt: null } },
          select: { projectGroup: { select: { name: true } } },
        },
      },
    });

    return records.map((project) => ({
      id: project.id,
      title: project.name,
      subtitle:
        project.groupProjects.map(({ projectGroup }) => projectGroup.name).join(", ") || undefined,
      badge: projectBadge(project.status, t),
      dormant: project.status !== "ACTIVE",
      href: withParams("/admin/projects", { project: project.id }),
      words: [project.slug, typeWords.project],
      notes: [{ text: project.notes, hint: t("AppShell.command.found.note") }],
    }));
  },
  moreHref: (matches, query) =>
    listFinds(matches, query, ({ title }) => title)
      ? withParams("/admin/projects", { q: query.trim() })
      : null,
};

export const projectGroups: SearchProvider = {
  type: "project-group",
  isAvailable: adminOnly,
  async load({ t }, db) {
    const groups = await db.projectGroup.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, slug: true, description: true, active: true },
    });

    return groups.map((group) => ({
      id: group.id,
      title: group.name,
      badge: group.active ? undefined : t("AppShell.command.badges.inactive"),
      dormant: !group.active,
      href: withParams("/admin/projects", { manageGroup: group.id }),
      words: [group.slug, typeWords.group],
      notes: [{ text: group.description, hint: t("AppShell.command.found.description") }],
    }));
  },
};

export const assignments: SearchProvider = {
  type: "assignment",
  isAvailable: adminOnly,
  async load({ t }, db) {
    const records = await db.projectAssignment.findMany({
      where: { member: liveMember, project: findableProject },
      select: {
        id: true,
        active: true,
        notes: true,
        member: { select: { displayName: true, email: true, status: true } },
        project: { select: { id: true, name: true, slug: true, status: true } },
      },
    });

    return records.map(({ id, active, notes, member, project }) => {
      const dormant = !active || project.status !== "ACTIVE" || member.status === "INACTIVE";

      return {
        id,
        title: member.displayName,
        subtitle: project.name,
        badge:
          project.status === "ARCHIVED"
            ? projectBadge(project.status, t)
            : dormant
              ? t("AppShell.command.badges.inactive")
              : undefined,
        dormant,
        href: withParams("/admin/projects", { project: project.id }),
        words: [member.email, project.slug, typeWords.assignment],
        notes: [{ text: notes, hint: t("AppShell.command.found.note") }],
      };
    });
  },
};

const rateNote = { where: { note: { not: null } }, select: { note: true } } as const;

/** One row per person, and no amount on it. */
export const rates: SearchProvider = {
  type: "rate",
  isAvailable: adminOnly,
  async load({ t }, db) {
    const members = await db.member.findMany({
      where: liveMember,
      select: {
        id: true,
        displayName: true,
        email: true,
        status: true,
        defaultRatePeriods: rateNote,
        projectAssignments: { select: { overrideRates: rateNote } },
      },
    });

    return members.map((member) => ({
      id: member.id,
      title: member.displayName,
      badge: memberBadge(member.status, t),
      dormant: member.status === "INACTIVE",
      href: withParams("/admin/rates", { member: member.id }),
      words: [member.email, typeWords.rate],
      notes: [
        ...member.defaultRatePeriods,
        ...member.projectAssignments.flatMap(({ overrideRates }) => overrideRates),
      ].map(({ note }) => ({ text: note, hint: t("AppShell.command.found.note") })),
    }));
  },
};

function memberBadge(status: string, t: SearchContext["t"]) {
  if (status === "INACTIVE") return t("AppShell.command.badges.inactive");
  if (status === "INVITED") return t("AppShell.command.badges.invited");
  return undefined;
}

function projectBadge(status: string, t: SearchContext["t"]) {
  if (status === "ARCHIVED") return t("AppShell.command.badges.archived");
  if (status === "INACTIVE") return t("AppShell.command.badges.inactive");
  return undefined;
}
