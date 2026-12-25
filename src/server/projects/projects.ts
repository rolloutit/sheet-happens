import {
  DEFAULT_PROJECT_COLOR_TOKEN,
  isProjectColorToken,
  type ProjectColorToken,
} from "@/src/lib/project-colors";
import { firstSearchParam, listSearchParam, uniqueValues } from "@/src/lib/search-params";
import { prisma } from "@/src/server/db/client";
import { anyOf } from "@/src/server/db/any-of";
import type { Prisma } from "@/src/server/db/generated/client";

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export type ProjectLifecycleStatus = "ACTIVE" | "INACTIVE" | "ARCHIVED";
export type ProjectBillingType = "HOURLY" | "FIXED_FEE";
export type ProjectListSearchParams = Record<string, string | string[] | undefined>;
export type ProjectStatusFilter = Exclude<ProjectLifecycleStatus, "ARCHIVED"> | "";
export type ProjectTypeFilter = "internal" | "external" | "";
export type ProjectTimelineFilter = "current" | "future" | "ended" | "";
export type ProjectAssignmentFilter = "assigned" | "unassigned" | "";

export type ProjectFilters = {
  query: string;
  status: ProjectStatusFilter;
  type: ProjectTypeFilter;
  /** Empty means every timeline, the same way no filter at all does. */
  timelines: Exclude<ProjectTimelineFilter, "">[];
  /** May contain the `ungrouped` pseudo-group alongside real group ids. */
  groups: string[];
  assignment: ProjectAssignmentFilter;
  page: number;
  pageSize: number;
};

export type ProjectInput = {
  name: string;
  slug?: string;
  colorToken?: ProjectColorToken;
  startsOn?: Date | null;
  endsOn?: Date | null;
  isInternal?: boolean;
  /** How the client pays. Admin only: member pages never get it. */
  billingType?: ProjectBillingType;
  notes?: string | null;
};

export type CreateProjectInput = ProjectInput & {
  actorMemberId: string;
  requestMetadata?: ProjectRequestMetadata;
};

export type UpdateProjectInput = ProjectInput & {
  /** Required here: leaving it out would turn a fixed-fee project back into an hourly one. */
  billingType: ProjectBillingType;
  projectId: string;
  actorMemberId: string;
  requestMetadata?: ProjectRequestMetadata;
};

export type ChangeProjectStatusInput = {
  projectId: string;
  status: Exclude<ProjectLifecycleStatus, "ARCHIVED">;
  actorMemberId: string;
  requestMetadata?: ProjectRequestMetadata;
};

export type ArchiveProjectInput = {
  projectId: string;
  actorMemberId: string;
  requestMetadata?: ProjectRequestMetadata;
};

export type ProjectRequestMetadata = {
  ipAddress?: string | null;
  userAgent?: string | null;
};

export type AdminProjectRow = {
  id: string;
  name: string;
  slug: string;
  colorToken: ProjectColorToken;
  status: ProjectLifecycleStatus;
  startsOn: string | null;
  endsOn: string | null;
  isInternal: boolean;
  billingType: ProjectBillingType;
  notes: string | null;
  assignmentCount: number;
  groupCount: number;
  groups: AdminProjectGroupSummary[];
  updatedAt: string;
};

export type AdminProjectOptionRow = Pick<
  AdminProjectRow,
  "id" | "name" | "slug" | "colorToken" | "status" | "startsOn" | "endsOn" | "isInternal"
>;

export type ProjectStats = {
  totalProjects: number;
  activeProjects: number;
  internalProjects: number;
};

export type ProjectListResult = {
  rows: AdminProjectRow[];
  filters: ProjectFilters;
  totalItems: number;
  totalPages: number;
  pageStart: number;
  pageEnd: number;
  stats: ProjectStats;
};

export type AdminProjectGroupSummary = {
  id: string;
  name: string;
  slug: string;
};

type ProjectManagementDb = {
  $transaction<T>(callback: (tx: ProjectManagementTransaction) => Promise<T>): Promise<T>;
  project: {
    count(args: { where?: Prisma.ProjectWhereInput }): Promise<number>;
    findMany(args: {
      where: Prisma.ProjectWhereInput;
      orderBy: Array<Record<string, "asc" | "desc">>;
      select: ProjectListSelect | ProjectOptionSelect;
      skip?: number;
      take?: number;
    }): Promise<Array<ProjectListRecord | ProjectOptionRecord>>;
  };
};

type ProjectManagementTransaction = {
  project: {
    findUnique(args: {
      where: { id?: string; slug?: string };
      select: ProjectSelect;
    }): Promise<ProjectRecord | null>;
    create(args: {
      data: {
        name: string;
        slug: string;
        colorToken: ProjectColorToken;
        status: ProjectLifecycleStatus;
        startsOn: Date | null;
        endsOn: Date | null;
        isInternal: boolean;
        billingType: ProjectBillingType;
        notes: string | null;
        createdByMemberId: string;
        updatedByMemberId: string;
      };
      select: { id: true; slug: true };
    }): Promise<{ id: string; slug: string }>;
    update(args: {
      where: { id: string };
      data: Partial<{
        name: string;
        slug: string;
        colorToken: ProjectColorToken;
        status: ProjectLifecycleStatus;
        startsOn: Date | null;
        endsOn: Date | null;
        isInternal: boolean;
        billingType: ProjectBillingType;
        notes: string | null;
        deletedAt: Date | null;
        updatedByMemberId: string;
      }>;
      select: { id: true };
    }): Promise<{ id: string }>;
  };
  auditLog: {
    create(args: {
      data: {
        actorMemberId: string;
        action: string;
        targetType: "project";
        targetId: string;
        before?: Record<string, unknown>;
        after?: Record<string, unknown>;
        ipAddress?: string | null;
        userAgent?: string | null;
      };
    }): Promise<unknown>;
  };
};

type ProjectSelect = {
  id: true;
  name: true;
  slug: true;
  colorToken: true;
  status: true;
  startsOn: true;
  endsOn: true;
  isInternal: true;
  billingType: true;
  notes: true;
  deletedAt: true;
};

type ProjectRecord = {
  id: string;
  name: string;
  slug: string;
  colorToken: ProjectColorToken;
  status: ProjectLifecycleStatus;
  startsOn: Date | null;
  endsOn: Date | null;
  isInternal: boolean;
  billingType: ProjectBillingType;
  notes: string | null;
  deletedAt: Date | null;
};

type ProjectListSelect = ProjectSelect & {
  updatedAt: true;
  groupProjects: {
    orderBy: {
      projectGroup: {
        name: "asc";
      };
    };
    select: {
      projectGroup: {
        select: ProjectGroupSummarySelect;
      };
    };
  };
  _count: {
    select: {
      assignments: true;
    };
  };
};

type ProjectOptionSelect = Pick<
  ProjectSelect,
  "id" | "name" | "slug" | "colorToken" | "status" | "startsOn" | "endsOn" | "isInternal"
>;

type ProjectListRecord = ProjectRecord & {
  updatedAt: Date;
  groupProjects: Array<{
    projectGroup: ProjectGroupSummaryRecord;
  }>;
  _count: {
    assignments: number;
  };
};

type ProjectOptionRecord = Pick<
  ProjectRecord,
  "id" | "name" | "slug" | "colorToken" | "status" | "startsOn" | "endsOn" | "isInternal"
>;

type ProjectGroupSummarySelect = {
  id: true;
  name: true;
  slug: true;
  deletedAt: true;
};

type ProjectGroupSummaryRecord = {
  id: string;
  name: string;
  slug: string;
  deletedAt: Date | null;
};

type NormalizedProjectInput = {
  name: string;
  slug: string;
  colorToken: ProjectColorToken;
  startsOn: Date | null;
  endsOn: Date | null;
  isInternal: boolean;
  billingType: ProjectBillingType;
  notes: string | null;
};

type ProjectChangeSet = {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  data: Partial<NormalizedProjectInput>;
};

const projectSelect = {
  id: true,
  name: true,
  slug: true,
  colorToken: true,
  status: true,
  startsOn: true,
  endsOn: true,
  isInternal: true,
  billingType: true,
  notes: true,
  deletedAt: true,
} satisfies ProjectSelect;

const projectListSelect = {
  ...projectSelect,
  updatedAt: true,
  groupProjects: {
    orderBy: {
      projectGroup: {
        name: "asc",
      },
    },
    select: {
      projectGroup: {
        select: {
          id: true,
          name: true,
          slug: true,
          deletedAt: true,
        },
      },
    },
  },
  _count: {
    select: {
      assignments: true,
    },
  },
} satisfies ProjectListSelect;

const projectOptionSelect = {
  id: true,
  name: true,
  slug: true,
  colorToken: true,
  status: true,
  startsOn: true,
  endsOn: true,
  isInternal: true,
} satisfies ProjectOptionSelect;

export class ProjectManagementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectManagementError";
  }
}

export async function listProjectsForAdmin(
  deps: { db?: ProjectManagementDb } = {},
): Promise<AdminProjectRow[]> {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);
  const projects = await db.project.findMany({
    where: {
      deletedAt: null,
    },
    orderBy: [{ status: "asc" }, { name: "asc" }],
    select: projectListSelect,
  });

  return (projects as ProjectListRecord[]).map(mapProjectToAdminRow);
}

export async function listProjectDirectoryForAdmin(
  searchParams: ProjectListSearchParams = {},
  deps: { db?: ProjectManagementDb; today?: Date } = {},
): Promise<ProjectListResult> {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);
  const today = toDateOnly(deps.today ?? new Date());
  const filters = normalizeProjectFilters(searchParams);
  const where = buildProjectWhere(filters, today);
  const baseWhere: Prisma.ProjectWhereInput = {
    deletedAt: null,
  };

  const [totalItems, totalProjects, activeProjects, internalProjects] = await Promise.all([
    db.project.count({ where }),
    db.project.count({ where: baseWhere }),
    db.project.count({
      where: {
        ...baseWhere,
        status: "ACTIVE",
      },
    }),
    db.project.count({
      where: {
        ...baseWhere,
        isInternal: true,
      },
    }),
  ]);
  const totalPages = Math.max(1, Math.ceil(totalItems / filters.pageSize));
  const safeFilters = {
    ...filters,
    page: Math.min(filters.page, totalPages),
  };
  const skip = (safeFilters.page - 1) * safeFilters.pageSize;
  const projects = await db.project.findMany({
    where,
    orderBy: [{ status: "asc" }, { name: "asc" }],
    select: projectListSelect,
    skip,
    take: safeFilters.pageSize,
  });

  return {
    rows: (projects as ProjectListRecord[]).map(mapProjectToAdminRow),
    filters: safeFilters,
    totalItems,
    totalPages,
    pageStart: totalItems === 0 ? 0 : skip + 1,
    pageEnd: Math.min(skip + projects.length, totalItems),
    stats: {
      totalProjects,
      activeProjects,
      internalProjects,
    },
  };
}

/**
 * One project by id, whatever page of the directory it is on. Unlike the directory this also finds
 * an archived one, which is a project with both `ARCHIVED` and `deletedAt` set.
 */
export async function getProjectForAdmin(
  projectId: string,
  deps: { db?: ProjectManagementDb } = {},
): Promise<AdminProjectRow | null> {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);
  const projects = await db.project.findMany({
    where: { id: projectId, OR: [{ deletedAt: null }, { status: "ARCHIVED" }] },
    orderBy: [{ name: "asc" }],
    select: projectListSelect,
  });
  const project = (projects as ProjectListRecord[]).at(0);

  return project ? mapProjectToAdminRow(project) : null;
}

export async function listProjectOptionsForAdmin(
  deps: { db?: ProjectManagementDb } = {},
): Promise<AdminProjectOptionRow[]> {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);
  const projects = await db.project.findMany({
    where: {
      deletedAt: null,
    },
    orderBy: [{ status: "asc" }, { name: "asc" }],
    select: projectOptionSelect,
  });

  return (projects as ProjectOptionRecord[]).map(mapProjectToOptionRow);
}

export function normalizeProjectFilters(
  searchParams: ProjectListSearchParams = {},
): ProjectFilters {
  return {
    query: firstSearchParam(searchParams.q).trim().slice(0, 120),
    status: normalizeProjectStatusFilter(firstSearchParam(searchParams.status)),
    type: normalizeProjectTypeFilter(firstSearchParam(searchParams.type)),
    timelines: listSearchParam(searchParams.timeline)
      .map(normalizeProjectTimelineFilter)
      .filter((timeline): timeline is Exclude<ProjectTimelineFilter, ""> => timeline !== ""),
    // Deduped after normalizing: two values differing only in whitespace are one group.
    groups: uniqueValues(listSearchParam(searchParams.group).map(normalizeProjectGroupFilter)),
    assignment: normalizeProjectAssignmentFilter(firstSearchParam(searchParams.assignment)),
    page: parsePositiveInteger(firstSearchParam(searchParams.page), DEFAULT_PAGE),
    pageSize: Math.min(
      parsePositiveInteger(firstSearchParam(searchParams.pageSize), DEFAULT_PAGE_SIZE),
      MAX_PAGE_SIZE,
    ),
  };
}

export function buildProjectWhere(
  filters: ProjectFilters,
  today: Date = toDateOnly(new Date()),
): Prisma.ProjectWhereInput {
  const and: Prisma.ProjectWhereInput[] = [
    {
      deletedAt: null,
    },
  ];

  if (filters.query) {
    const containsFilter = {
      contains: filters.query,
      mode: "insensitive" as const,
    };

    and.push({
      OR: [
        { name: containsFilter },
        { slug: containsFilter },
        { notes: containsFilter },
        {
          groupProjects: {
            some: {
              projectGroup: {
                deletedAt: null,
                OR: [{ name: containsFilter }, { slug: containsFilter }],
              },
            },
          },
        },
        {
          assignments: {
            some: {
              member: {
                deletedAt: null,
                OR: [
                  { email: containsFilter },
                  { firstName: containsFilter },
                  { lastName: containsFilter },
                  { displayName: containsFilter },
                ],
              },
            },
          },
        },
      ],
    });
  }

  if (filters.status) {
    and.push({
      status: filters.status,
    });
  }

  if (filters.type) {
    and.push({
      isInternal: filters.type === "internal",
    });
  }

  const timelineClause = buildTimelineClause(filters.timelines, today);

  if (timelineClause) and.push(timelineClause);

  const groupClause = buildGroupClause(filters.groups);

  if (groupClause) and.push(groupClause);

  if (filters.assignment === "assigned") {
    and.push({
      assignments: {
        some: buildCurrentAssignmentWhere(today),
      },
    });
  } else if (filters.assignment === "unassigned") {
    and.push({
      assignments: {
        none: buildCurrentAssignmentWhere(today),
      },
    });
  }

  return {
    AND: and,
  };
}

export async function createProject(
  input: CreateProjectInput,
  deps: { db?: ProjectManagementDb } = {},
) {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);
  const project = normalizeProjectInput(input);

  return db.$transaction(async (tx) => {
    await assertSlugAvailable(tx, project.slug);

    const created = await tx.project.create({
      data: {
        ...project,
        status: "ACTIVE",
        createdByMemberId: input.actorMemberId,
        updatedByMemberId: input.actorMemberId,
      },
      select: {
        id: true,
        slug: true,
      },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "project.created",
        targetType: "project",
        targetId: created.id,
        after: serializeProjectInput(project),
        ...input.requestMetadata,
      },
    });

    return created;
  });
}

export async function updateProject(
  input: UpdateProjectInput,
  deps: { db?: ProjectManagementDb } = {},
) {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);
  const nextProject = normalizeProjectInput(input);

  return db.$transaction(async (tx) => {
    const currentProject = await findMutableProject(tx, input.projectId);

    if (nextProject.slug !== currentProject.slug) {
      await assertSlugAvailable(tx, nextProject.slug, currentProject.id);
    }

    const changes = getProjectChanges(currentProject, nextProject);

    if (!Object.keys(changes.after).length) {
      return {
        projectId: currentProject.id,
        changed: false,
      };
    }

    await tx.project.update({
      where: {
        id: currentProject.id,
      },
      data: {
        ...changes.data,
        updatedByMemberId: input.actorMemberId,
      },
      select: {
        id: true,
      },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "project.updated",
        targetType: "project",
        targetId: currentProject.id,
        before: changes.before,
        after: changes.after,
        ...input.requestMetadata,
      },
    });

    return {
      projectId: currentProject.id,
      changed: true,
    };
  });
}

export async function changeProjectStatus(
  input: ChangeProjectStatusInput,
  deps: { db?: ProjectManagementDb } = {},
) {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);

  return db.$transaction(async (tx) => {
    const project = await findMutableProject(tx, input.projectId);

    if (project.status === input.status) {
      return {
        projectId: project.id,
        changed: false,
      };
    }

    await tx.project.update({
      where: {
        id: project.id,
      },
      data: {
        status: input.status,
        updatedByMemberId: input.actorMemberId,
      },
      select: {
        id: true,
      },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "project.status_changed",
        targetType: "project",
        targetId: project.id,
        before: {
          status: project.status,
        },
        after: {
          status: input.status,
        },
        ...input.requestMetadata,
      },
    });

    return {
      projectId: project.id,
      changed: true,
    };
  });
}

export async function archiveProject(
  input: ArchiveProjectInput,
  deps: { db?: ProjectManagementDb; now?: () => Date } = {},
) {
  const db = deps.db ?? (prisma as unknown as ProjectManagementDb);
  const now = deps.now?.() ?? new Date();

  return db.$transaction(async (tx) => {
    const project = await findProject(tx, input.projectId);

    if (project.deletedAt || project.status === "ARCHIVED") {
      throw new ProjectManagementError("This project is already archived.");
    }

    await tx.project.update({
      where: {
        id: project.id,
      },
      data: {
        status: "ARCHIVED",
        deletedAt: now,
        updatedByMemberId: input.actorMemberId,
      },
      select: {
        id: true,
      },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.actorMemberId,
        action: "project.archived",
        targetType: "project",
        targetId: project.id,
        before: {
          status: project.status,
          deletedAt: project.deletedAt,
        },
        after: {
          status: "ARCHIVED",
          deletedAt: now,
        },
        ...input.requestMetadata,
      },
    });

    return {
      projectId: project.id,
    };
  });
}

function normalizeProjectInput(input: ProjectInput): NormalizedProjectInput {
  const name = input.name.trim();
  const slug = normalizeProjectSlug(input.slug || name);
  const colorToken = input.colorToken ?? DEFAULT_PROJECT_COLOR_TOKEN;
  const startsOn = input.startsOn ? toDateOnly(input.startsOn) : null;
  const endsOn = input.endsOn ? toDateOnly(input.endsOn) : null;
  const notes = input.notes?.trim() || null;

  if (!name) {
    throw new ProjectManagementError("Project name is required.");
  }

  if (!slug) {
    throw new ProjectManagementError("Project slug is required.");
  }

  if (!isProjectColorToken(colorToken)) {
    throw new ProjectManagementError("Project color is not supported.");
  }

  if (startsOn && endsOn && endsOn < startsOn) {
    throw new ProjectManagementError("Project end date cannot be before the start date.");
  }

  return {
    name,
    slug,
    colorToken,
    startsOn,
    endsOn,
    isInternal: Boolean(input.isInternal),
    billingType: input.billingType ?? "HOURLY",
    notes,
  };
}

function normalizeProjectSlug(value: string) {
  return value
    .trim()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

async function assertSlugAvailable(
  tx: ProjectManagementTransaction,
  slug: string,
  currentProjectId?: string,
) {
  const existingProject = await tx.project.findUnique({
    where: {
      slug,
    },
    select: projectSelect,
  });

  if (existingProject && existingProject.id !== currentProjectId) {
    throw new ProjectManagementError("A project with this slug already exists.");
  }
}

async function findProject(tx: ProjectManagementTransaction, projectId: string) {
  const project = await tx.project.findUnique({
    where: {
      id: projectId,
    },
    select: projectSelect,
  });

  if (!project) {
    throw new ProjectManagementError("Project does not exist.");
  }

  return project;
}

async function findMutableProject(tx: ProjectManagementTransaction, projectId: string) {
  const project = await findProject(tx, projectId);

  if (project.deletedAt || project.status === "ARCHIVED") {
    throw new ProjectManagementError("Archived projects cannot be changed.");
  }

  return project;
}

function getProjectChanges(current: ProjectRecord, next: NormalizedProjectInput): ProjectChangeSet {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const data: Partial<NormalizedProjectInput> = {};

  for (const key of Object.keys(next) as Array<keyof NormalizedProjectInput>) {
    collectProjectChange(key, current, next, before, after, data);
  }

  return {
    before,
    after,
    data,
  };
}

function collectProjectChange<K extends keyof NormalizedProjectInput>(
  key: K,
  current: ProjectRecord,
  next: NormalizedProjectInput,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  data: Partial<NormalizedProjectInput>,
) {
  const currentValue = current[key];
  const nextValue = next[key];
  const changed =
    currentValue instanceof Date && nextValue instanceof Date
      ? formatDateOnly(currentValue) !== formatDateOnly(nextValue)
      : currentValue !== nextValue;

  if (!changed) return;

  before[key] = serializeAuditValue(currentValue);
  after[key] = serializeAuditValue(nextValue);
  data[key] = nextValue;
}

function mapProjectToAdminRow(project: ProjectListRecord): AdminProjectRow {
  const groups = project.groupProjects
    .map((groupProject) => groupProject.projectGroup)
    .filter((group) => !group.deletedAt)
    .map((group) => ({
      id: group.id,
      name: group.name,
      slug: group.slug,
    }));

  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    colorToken: project.colorToken,
    status: project.status,
    startsOn: project.startsOn ? formatDateOnly(project.startsOn) : null,
    endsOn: project.endsOn ? formatDateOnly(project.endsOn) : null,
    isInternal: project.isInternal,
    billingType: project.billingType,
    notes: project.notes,
    assignmentCount: project._count.assignments,
    groupCount: groups.length,
    groups,
    updatedAt: project.updatedAt.toISOString(),
  };
}

function mapProjectToOptionRow(project: ProjectOptionRecord): AdminProjectOptionRow {
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    colorToken: project.colorToken,
    status: project.status,
    startsOn: project.startsOn ? formatDateOnly(project.startsOn) : null,
    endsOn: project.endsOn ? formatDateOnly(project.endsOn) : null,
    isInternal: project.isInternal,
  };
}

function buildCurrentProjectDateWhere(today: Date): Prisma.ProjectWhereInput {
  return {
    AND: [
      {
        OR: [
          {
            startsOn: null,
          },
          {
            startsOn: {
              lte: today,
            },
          },
        ],
      },
      {
        OR: [
          {
            endsOn: null,
          },
          {
            endsOn: {
              gte: today,
            },
          },
        ],
      },
    ],
  };
}

function buildCurrentAssignmentWhere(today: Date): Prisma.ProjectAssignmentWhereInput {
  return {
    active: true,
    validFrom: {
      lte: today,
    },
    OR: [
      {
        validTo: null,
      },
      {
        validTo: {
          gte: today,
        },
      },
    ],
    member: {
      deletedAt: null,
      status: {
        not: "DELETED",
      },
    },
  };
}

function parsePositiveInteger(value: string, fallback: number) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeProjectStatusFilter(value: string): ProjectStatusFilter {
  if (value === "ACTIVE" || value === "INACTIVE") return value;
  return "";
}

function normalizeProjectTypeFilter(value: string): ProjectTypeFilter {
  if (value === "internal" || value === "external") return value;
  return "";
}

/**
 * Each timeline is its own date comparison rather than a value of one column, so several of
 * them are alternatives: `current` and `future` together is the live portfolio.
 */
function buildTimelineClause(timelines: Exclude<ProjectTimelineFilter, "">[], today: Date) {
  return anyOf(
    // Switched rather than chained so adding a timeline is a type error here instead of
    // silently falling through to "ended".
    timelines.map<Prisma.ProjectWhereInput>((timeline) => {
      switch (timeline) {
        case "current":
          return buildCurrentProjectDateWhere(today);
        case "future":
          return { startsOn: { gt: today } };
        case "ended":
          return { endsOn: { lt: today } };
      }
    }),
  );
}

/**
 * `ungrouped` is the absence of a group rather than one of them, so it cannot join the same
 * `in` as real group ids — picking it alongside a group means "either".
 */
function buildGroupClause(groups: string[]) {
  const groupIds = groups.filter((group) => group !== "ungrouped");
  const clauses: Prisma.ProjectWhereInput[] = [];

  if (groupIds.length < groups.length) {
    clauses.push({
      groupProjects: {
        none: {
          projectGroup: {
            deletedAt: null,
          },
        },
      },
    });
  }

  if (groupIds.length > 0) {
    clauses.push({
      groupProjects: {
        some: {
          projectGroupId: { in: groupIds },
          projectGroup: {
            deletedAt: null,
          },
        },
      },
    });
  }

  return anyOf(clauses);
}

function normalizeProjectTimelineFilter(value: string): ProjectTimelineFilter {
  if (value === "current" || value === "future" || value === "ended") return value;
  return "";
}

function normalizeProjectGroupFilter(value: string) {
  const normalized = value.trim().slice(0, 80);
  return normalized || "";
}

function normalizeProjectAssignmentFilter(value: string): ProjectAssignmentFilter {
  if (value === "assigned" || value === "unassigned") return value;
  return "";
}

function serializeAuditValue(value: unknown) {
  return value instanceof Date ? formatDateOnly(value) : value;
}

function serializeProjectInput(project: NormalizedProjectInput) {
  return {
    ...project,
    startsOn: project.startsOn ? formatDateOnly(project.startsOn) : null,
    endsOn: project.endsOn ? formatDateOnly(project.endsOn) : null,
  };
}

function toDateOnly(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function formatDateOnly(date: Date) {
  return date.toISOString().slice(0, 10);
}
