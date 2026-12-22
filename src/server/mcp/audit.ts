import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";

import type { McpActor } from "./actor";

type AuditDb = { auditLog: { create: (args: unknown) => Promise<unknown> } };

/**
 * One row per admin read, the way the REST API records its cross-member reads. The arguments are
 * ids, dates and enums only — no admin read takes free text — so the row says what was looked at
 * without repeating what came back.
 */
export async function recordMcpAdminRead(
  actor: McpActor,
  details: { tool: string; args: unknown },
  deps: { db?: AuditDb } = {},
) {
  const db = deps.db ?? (prisma as unknown as AuditDb);

  await db.auditLog.create({
    data: {
      actorMemberId: actor.member.id,
      action: "mcp.admin_read",
      targetType: "mcp_connection",
      targetId: actor.clientId,
      after: { tool: details.tool, arguments: details.args as Prisma.InputJsonValue },
      ...actor.requestMetadata,
    },
  });
}
