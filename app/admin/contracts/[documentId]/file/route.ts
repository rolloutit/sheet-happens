import { z } from "zod";

import { empty, forAdmin } from "@/app/admin/contracts/route-helpers";
import { createContractFile } from "@/src/server/contracts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const requestSchema = z.object({
  documentId: z.uuid(),
  language: z.enum(["hu", "en"]),
  format: z.enum(["docx", "pdf"]),
});

type RouteContext = { params: Promise<{ documentId: string }> };

/** A finished document as a Word file or a PDF, in one language. Admins only; every one is audited. */
export async function GET(request: Request, { params }: RouteContext) {
  const query = new URL(request.url).searchParams;
  const parsed = requestSchema.safeParse({
    documentId: (await params).documentId,
    language: query.get("lang"),
    format: query.get("format"),
  });

  return forAdmin(request, async (actor) => {
    if (!parsed.success) return empty(404);
    const file = await createContractFile(parsed.data, actor);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": file.contentType,
        // The name is ASCII by construction, see `buildReference`.
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  });
}
