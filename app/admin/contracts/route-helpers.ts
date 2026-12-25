import { requireAdminAppMemberForAction } from "@/src/server/auth/app-access";
import { authErrorStatus } from "@/src/server/auth/route-errors";
import { ContractError, type ActorContext } from "@/src/server/contracts";

/**
 * Runs a download for an admin. Everybody else gets the same 404 as for a document that does not
 * exist, so the address says nothing about who has an order.
 */
export async function forAdmin(
  request: Request,
  work: (actor: ActorContext) => Promise<Response>,
): Promise<Response> {
  try {
    const { member } = await requireAdminAppMemberForAction();
    return await work({
      actorMemberId: member.id,
      requestMetadata: {
        ipAddress: request.headers.get("x-forwarded-for"),
        userAgent: request.headers.get("user-agent"),
      },
    });
  } catch (error) {
    const authStatus = authErrorStatus(error);
    if (authStatus) return empty(authStatus === 401 ? 401 : 404);
    if (error instanceof ContractError && error.code !== "render_failed") return empty(404);

    console.error("[contracts] download failed", error instanceof Error ? error.name : "unknown");
    return empty(500);
  }
}

export function empty(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });
}
