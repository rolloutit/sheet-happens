import { requireApiTokenScope } from "@/src/server/api-tokens";
import {
  CONTRACTOR_INVOICE_MAX_BYTES,
  contractorInvoiceFieldsSchema,
  normalizeInvoiceContentType,
  uploadContractorInvoice,
} from "@/src/server/invoices";
import {
  apiJson,
  handleApiRequest,
  parseMonthPathParam,
  readTimesheetStatusAfterWrite,
  requireContractor,
  RestApiError,
  validationError,
} from "@/src/server/rest-api";
import { formatDateOnly } from "@/src/server/time-tracking";

type UploadInvoiceRouteContext = { params: Promise<{ month: string }> };

/** Room for the multipart boundaries and text fields around a maximum-size PDF. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const MAX_BODY_BYTES = CONTRACTOR_INVOICE_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;

const fieldsSchema = contractorInvoiceFieldsSchema.extend({
  invoiceRole: contractorInvoiceFieldsSchema.shape.invoiceRole.optional(),
});

export async function POST(request: Request, { params }: UploadInvoiceRouteContext) {
  return handleApiRequest(request, "[api/v1] invoice upload failed", async (actor) => {
    requireApiTokenScope(actor, "invoices:write");

    const periodStart = parseMonthPathParam((await params).month);

    requireContractor(actor);

    const contentType = request.headers.get("content-type");

    if (!contentType?.toLowerCase().startsWith("multipart/form-data")) {
      throw new RestApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Send multipart/form-data.");
    }

    const declaredLength = Number(request.headers.get("content-length"));

    // Cheap early refusal when the client declares its size; the stream cap below is the real guard.
    if (declaredLength > MAX_BODY_BYTES) throw tooLarge();

    const form = await readCappedFormData(request, contentType);

    const parsed = fieldsSchema.safeParse({
      invoiceRole: textField(form, "invoiceRole"),
      invoiceNumber: textField(form, "invoiceNumber"),
      declaredAmount: textField(form, "declaredAmount"),
      currencyCode: textField(form, "currencyCode"),
    });

    if (!parsed.success) throw validationError(parsed.error);

    const file = form.get("file");

    if (!(file instanceof File) || file.size <= 0) {
      throw new RestApiError(400, "VALIDATION", "Invoice PDF is required.", {
        details: { fields: { file: ["Attach the invoice PDF as `file`."] } },
      });
    }

    if (file.size > CONTRACTOR_INVOICE_MAX_BYTES) throw tooLarge();

    const result = await uploadContractorInvoice({
      memberId: actor.member.id,
      actorMemberId: actor.member.id,
      periodStart,
      ...(parsed.data.invoiceRole ? { invoiceRole: parsed.data.invoiceRole } : {}),
      invoiceNumber: parsed.data.invoiceNumber,
      declaredAmount: parsed.data.declaredAmount,
      currencyCode: parsed.data.currencyCode.toUpperCase(),
      file: {
        bytes: Buffer.from(await file.arrayBuffer()),
        originalFilename: file.name || "invoice.pdf",
        contentType: normalizeInvoiceContentType(file),
        byteSize: file.size,
      },
      requestMetadata: actor.requestMetadata,
    });

    return apiJson(
      {
        month: formatDateOnly(periodStart).slice(0, 7),
        invoiceId: result.invoiceId,
        documentId: result.documentId,
        timesheetId: result.timesheetId,
        timesheetRevisionId: result.timesheetRevisionId,
        invoiceNumber: result.invoiceNumber,
        invoiceRole: result.invoiceRole,
        status: result.status,
        timesheet: await readTimesheetStatusAfterWrite(
          { memberId: actor.member.id, periodStart },
          "[api/v1] invoice upload",
        ),
      },
      201,
    );
  });
}

/**
 * Route handlers have no body limit of their own (the 12 MB cap applies to Server Actions only), and
 * a chunked request carries no Content-Length. So the body is counted as it streams in and the
 * request is refused the moment it passes the cap, before `formData()` can buffer it whole.
 */
async function readCappedFormData(request: Request, contentType: string) {
  if (!request.body) {
    throw new RestApiError(400, "VALIDATION", "The multipart body could not be read.");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;

    received += value.byteLength;

    if (received > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }

    chunks.push(value);
  }

  const body = new Uint8Array(received);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return await new Response(body, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    throw new RestApiError(400, "VALIDATION", "The multipart body could not be read.");
  }
}

function textField(form: FormData, name: string) {
  const value = form.get(name);

  return typeof value === "string" ? value : undefined;
}

function tooLarge() {
  return new RestApiError(
    413,
    "PAYLOAD_TOO_LARGE",
    `Invoice PDF must be at most ${CONTRACTOR_INVOICE_MAX_BYTES / (1024 * 1024)} MB.`,
    { details: { maxBytes: CONTRACTOR_INVOICE_MAX_BYTES } },
  );
}
