import {
  isSupportedCurrencyCode,
  isSupportedLocale,
  isSupportedTimeZone,
  normalizeCurrencyCode,
  normalizeLocale,
  normalizeTimeZone,
} from "@/src/lib/member-preferences";
import type { WorkSchedulePresetValue } from "@/src/lib/work-schedules";
import { openInitialSchedule } from "@/src/server/attendance/schedules";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { writeLeaveAllowance } from "@/src/server/leave/allowance";
import { sendInvitationEmail } from "@/src/server/auth/auth-emails";
import { getDefaultInvitationExpiresAt } from "@/src/server/users/invitation-expiry";
import { createInvitationToken, hashInvitationToken } from "@/src/server/users/invitation-tokens";

export type InviteMemberInput = {
  email: string;
  firstName: string;
  lastName: string;
  role?: "ADMIN" | "MEMBER";
  profile: "CONTRACTOR" | "EMPLOYEE";
  timezone: string;
  locale?: string;
  defaultCurrencyCode?: string;
  validFrom?: Date;
  /**
   * For an employee: the work schedule from the first working day, and optionally that year's
   * leave allowance. Ignored for a contractor.
   */
  employment?: {
    preset: WorkSchedulePresetValue;
    startDate: string;
    allowance?: { year: number; halfDays: number; note: string | null } | null;
  } | null;
  invitedByMemberId: string;
  expiresAt?: Date;
  appUrl?: string;
};

type InviteMemberDb = {
  $transaction<T>(callback: (tx: InviteMemberTransaction) => Promise<T>): Promise<T>;
};

type InviteMemberTransaction = {
  member: {
    findUnique(args: {
      where: { email: string };
      select: {
        id: true;
        status: true;
        deletedAt: true;
        authUserId: true;
      };
    }): Promise<{
      id: string;
      status: string;
      deletedAt: Date | null;
      authUserId: string | null;
    } | null>;
    create(args: {
      data: {
        email: string;
        firstName: string;
        lastName: string;
        displayName: string;
        role: "ADMIN" | "MEMBER";
        status: "INVITED";
        currentProfile: "CONTRACTOR" | "EMPLOYEE";
        defaultCurrencyCode: string;
        timezone: string;
        locale: string;
      };
      select: { id: true };
    }): Promise<{ id: string }>;
    update(args: {
      where: { id: string };
      data: {
        firstName: string;
        lastName: string;
        displayName: string;
        role: "ADMIN" | "MEMBER";
        status: "INVITED";
        currentProfile: "CONTRACTOR" | "EMPLOYEE";
        defaultCurrencyCode: string;
        timezone: string;
        locale: string;
        inactivatedAt: null;
      };
      select: { id: true };
    }): Promise<{ id: string }>;
  };
  memberProfilePeriod: {
    create(args: {
      data: {
        memberId: string;
        profile: "CONTRACTOR" | "EMPLOYEE";
        validFrom: Date;
        reason: string;
      };
    }): Promise<unknown>;
  };
  invitation: {
    findFirst(args: {
      where: {
        email: string;
        status: "PENDING";
        expiresAt: { gt: Date };
      };
      select: { id: true };
    }): Promise<{ id: string } | null>;
    create(args: {
      data: {
        email: string;
        firstName: string;
        lastName: string;
        role: "ADMIN" | "MEMBER";
        profile: "CONTRACTOR" | "EMPLOYEE";
        status: "PENDING";
        memberId: string;
        tokenHash: string;
        expiresAt: Date;
        invitedByMemberId: string;
      };
      select: { id: true };
    }): Promise<{ id: string }>;
  };
  auditLog: {
    create(args: {
      data: {
        actorMemberId: string;
        action: string;
        targetType: string;
        targetId: string;
        after: Record<string, unknown>;
      };
    }): Promise<unknown>;
  };
};

export type InviteMemberDeps = {
  db?: InviteMemberDb;
  /** Writes the employment details; defaults to the real one only with the real database. */
  writeEmployment?: (
    tx: InviteMemberTransaction,
    input: NonNullable<InviteMemberInput["employment"]> & {
      memberId: string;
      actorMemberId: string;
      now: Date;
    },
  ) => Promise<void>;
  sendEmail?: typeof sendInvitationEmail;
  createToken?: typeof createInvitationToken;
  now?: () => Date;
};

export type InvitationConflictCode =
  | "EXISTING_MEMBER"
  | "INVALID_INVITATION_DETAILS"
  | "PENDING_INVITATION"
  | "UNSUPPORTED_PREFERENCES";

export class InvitationConflictError extends Error {
  constructor(
    message: string,
    readonly code: InvitationConflictCode,
  ) {
    super(message);
    this.name = "InvitationConflictError";
  }
}

export function normalizeInvitationEmail(email: string) {
  return email.trim().toLowerCase();
}

export function getDisplayName(firstName: string, lastName: string) {
  return [firstName.trim(), lastName.trim()].filter(Boolean).join(" ");
}

function getAppUrl(inputUrl?: string) {
  return (
    inputUrl ??
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.BETTER_AUTH_URL ??
    "http://localhost:3000"
  ).replace(/\/$/, "");
}

export function buildInvitationAcceptUrl(appUrl: string | undefined, token: string) {
  const url = new URL("/accept-invite", getAppUrl(appUrl));
  url.searchParams.set("token", token);
  return url.toString();
}

const defaultInvitationCurrencyCode = "HUF";
const defaultInvitationLocale = "hu";

export async function inviteMember(input: InviteMemberInput, deps: InviteMemberDeps = {}) {
  const db: InviteMemberDb = deps.db ?? (prisma as unknown as InviteMemberDb);
  const sendEmail = deps.sendEmail ?? sendInvitationEmail;
  const now = deps.now?.() ?? new Date();
  const createToken = deps.createToken ?? createInvitationToken;

  const email = normalizeInvitationEmail(input.email);
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const displayName = getDisplayName(firstName, lastName);
  const role = input.role ?? "MEMBER";
  const defaultCurrencyCode = normalizeCurrencyCode(
    input.defaultCurrencyCode ?? defaultInvitationCurrencyCode,
  );
  const timezone = normalizeTimeZone(input.timezone);
  const locale = normalizeLocale(input.locale ?? defaultInvitationLocale);
  const validFrom = input.validFrom ?? now;
  const expiresAt = input.expiresAt ?? getDefaultInvitationExpiresAt(now);
  const token = createToken();
  const tokenHash = hashInvitationToken(token);

  if (!email || !firstName || !lastName || !displayName) {
    throw new InvitationConflictError(
      "Invitation requires email, first name, and last name.",
      "INVALID_INVITATION_DETAILS",
    );
  }

  if (
    !isSupportedCurrencyCode(defaultCurrencyCode) ||
    !isSupportedTimeZone(timezone) ||
    !isSupportedLocale(locale)
  ) {
    throw new InvitationConflictError(
      "Invitation requires supported currency, timezone, and locale.",
      "UNSUPPORTED_PREFERENCES",
    );
  }

  const result = await db.$transaction(async (tx) => {
    const existingMember = await tx.member.findUnique({
      where: { email },
      select: {
        id: true,
        status: true,
        deletedAt: true,
        authUserId: true,
      },
    });

    if (existingMember && !canInviteExistingMember(existingMember)) {
      throw new InvitationConflictError(
        "A non-invited member already exists for this email.",
        "EXISTING_MEMBER",
      );
    }

    const pendingInvitation = await tx.invitation.findFirst({
      where: {
        email,
        status: "PENDING",
        expiresAt: {
          gt: now,
        },
      },
      select: {
        id: true,
      },
    });

    if (pendingInvitation) {
      throw new InvitationConflictError(
        "A pending invitation already exists for this email.",
        "PENDING_INVITATION",
      );
    }

    const member = existingMember
      ? await tx.member.update({
          where: {
            id: existingMember.id,
          },
          data: {
            firstName,
            lastName,
            displayName,
            role,
            status: "INVITED",
            currentProfile: input.profile,
            defaultCurrencyCode,
            timezone,
            locale,
            inactivatedAt: null,
          },
          select: {
            id: true,
          },
        })
      : await tx.member.create({
          data: {
            email,
            firstName,
            lastName,
            displayName,
            role,
            status: "INVITED",
            currentProfile: input.profile,
            defaultCurrencyCode,
            timezone,
            locale,
          },
          select: {
            id: true,
          },
        });

    if (!existingMember) {
      await tx.memberProfilePeriod.create({
        data: {
          memberId: member.id,
          profile: input.profile,
          validFrom,
          reason: "Initial invitation",
        },
      });
    }

    const writeEmployment = deps.writeEmployment ?? (deps.db ? null : writeInviteEmployment);
    if (input.profile === "EMPLOYEE" && input.employment && writeEmployment) {
      await writeEmployment(tx, {
        ...input.employment,
        memberId: member.id,
        actorMemberId: input.invitedByMemberId,
        now,
      });
    }

    const invitation = await tx.invitation.create({
      data: {
        email,
        firstName,
        lastName,
        role,
        profile: input.profile,
        status: "PENDING",
        memberId: member.id,
        tokenHash,
        expiresAt,
        invitedByMemberId: input.invitedByMemberId,
      },
      select: {
        id: true,
      },
    });

    await tx.auditLog.create({
      data: {
        actorMemberId: input.invitedByMemberId,
        action: "member.invited",
        targetType: "member",
        targetId: member.id,
        after: {
          invitationId: invitation.id,
          email,
          role,
          profile: input.profile,
        },
      },
    });

    return {
      invitationId: invitation.id,
      memberId: member.id,
    };
  });

  const acceptUrl = buildInvitationAcceptUrl(input.appUrl, token);
  await sendEmail({
    email,
    name: displayName,
    acceptUrl,
    locale,
  });

  return {
    ...result,
    email,
    acceptUrl,
    expiresAt,
  };
}

async function writeInviteEmployment(
  tx: InviteMemberTransaction,
  input: NonNullable<InviteMemberInput["employment"]> & {
    memberId: string;
    actorMemberId: string;
    now: Date;
  },
) {
  const client = tx as unknown as Prisma.TransactionClient;
  await openInitialSchedule(client, input);
  if (input.allowance) {
    await writeLeaveAllowance(client, {
      ...input.allowance,
      memberId: input.memberId,
      actorMemberId: input.actorMemberId,
      now: input.now,
    });
  }
}

function canInviteExistingMember(member: {
  status: string;
  deletedAt: Date | null;
  authUserId: string | null;
}) {
  if (member.deletedAt) {
    return false;
  }

  if (member.status === "INVITED") {
    return true;
  }

  return member.status === "INACTIVE" && !member.authUserId;
}
