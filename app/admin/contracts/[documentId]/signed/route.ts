import { NextResponse } from "next/server";
import { z } from "zod";

import { empty, forAdmin } from "@/app/admin/contracts/route-helpers";
import { createSignedCopyReadUrl } from "@/src/server/contracts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ documentId: string }> };

/** The signed PDF, through a link that works for a few minutes. Admins only; every one is audited. */
export async function GET(request: Request, { params }: RouteContext) {
  const documentId = z.uuid().safeParse((await params).documentId);

  return forAdmin(request, async (actor) => {
    if (!documentId.success) return empty(404);
    return NextResponse.redirect(await createSignedCopyReadUrl(documentId.data, actor), {
      headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    });
  });
}
