import type { InvoiceDetails } from "@/src/lib/invoice-details";
import { getInvoiceParties } from "@/src/server/contracts/invoice-parties";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { extractPdfText, type ExtractedText } from "@/src/server/search/files/extract";
import {
  isOcrAvailable,
  tesseract,
  type Ocr,
  type PageLayout,
  type PictureText,
} from "@/src/server/search/files/ocr";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";
import { formatDateOnly } from "@/src/server/time-tracking";

import { checkInvoiceText, type InvoiceTextChecks } from "./invoice-checks";
import { invoiceNumberKey } from "./invoice-number";
import { NEXT_READING } from "./invoice-text";

export type InvoiceWithSameNumber = {
  timesheetId: string;
  contractorName: string;
  /** First day of the month it was issued for. */
  periodStart: string;
  /** The same issuer used the number twice. Another contractor's may be a coincidence. */
  sameContractor: boolean;
};

export type InvoiceReviewChecks = {
  /** Null: nothing in the file could be read, as with a locked PDF or a poor scan. */
  text: InvoiceTextChecks | null;
  /**
   * Whether pictures in it had to be read to answer. `unread`: some could not be, so what is
   * missing may stand there.
   */
  pictures: "none" | "read" | "unread";
  /** What the contractor entered about their own business and no admin has looked at yet. */
  unconfirmedSeller: (InvoiceDetails & { memberId: string }) | null;
  sameNumber: InvoiceWithSameNumber[];
};

type Deps = {
  db?: Prisma.TransactionClient;
  storage?: () => ObjectStorage;
  extract?: (bytes: Uint8Array) => Promise<ExtractedText>;
  /** `null` where pictures cannot be read. Left out: whatever this machine can do. */
  ocr?: Ocr | null;
};

/**
 * What the app can tell about an uploaded invoice before an admin decides on it. Read afresh every
 * time and never stored: the parties' details can be corrected after the upload.
 */
export async function getInvoiceChecksForAdmin(
  invoiceId: string,
  { db = prisma, storage = getObjectStorage, extract = extractPdfText, ocr }: Deps = {},
): Promise<InvoiceReviewChecks | null> {
  const invoice = await db.contractorInvoice.findUnique({
    where: { id: invoiceId },
    select: {
      invoiceNumber: true,
      document: { select: { id: true, storageBucket: true, storageKey: true, deletedAt: true } },
      timesheet: { select: { contractorMemberId: true, periodStart: true, periodEnd: true } },
      timesheetRevision: {
        select: {
          totalAmount: true,
          totalMinutes: true,
          currencyCode: true,
          snapshotLines: { select: { projectId: true, durationMinutes: true, hourlyRate: true } },
        },
      },
    },
  });
  if (!invoice || invoice.document.deletedAt) return null;

  const { timesheet, timesheetRevision: revision } = invoice;
  const memberId = timesheet.contractorMemberId;
  const [file, { sellerIsUnconfirmed, ...parties }, sameNumber] = await Promise.all([
    readFile(invoice.document, { storage, extract }),
    getInvoiceParties(memberId, db),
    findSameNumber(db, { invoiceId, memberId, invoiceNumber: invoice.invoiceNumber }),
  ]);
  const check = (text: string) =>
    text.trim()
      ? checkInvoiceText(text, {
          ...parties,
          invoiceNumber: invoice.invoiceNumber,
          amount: revision.totalAmount?.toString() ?? null,
          currencyCode: revision.currencyCode,
          period: {
            start: formatDateOnly(timesheet.periodStart),
            end: formatDateOnly(timesheet.periodEnd),
          },
          totalMinutes: revision.totalMinutes,
          hours: revision.snapshotLines.map((line) => ({
            projectId: line.projectId,
            minutes: line.durationMinutes,
            hourlyRate: line.hourlyRate.toString(),
          })),
        })
      : null;

  let text = file ? check(file.text) : null;
  let pictures: InvoiceReviewChecks["pictures"] = "none";
  // Reading a picture takes seconds, so not when the invoice's own text has answered everything.
  if (file && file.scannedPages.length > 0 && !(text && isComplete(text))) {
    let all = file.text;
    for (const layout of ["form", "any"] as const) {
      const seen = await readPictures(invoice.document.id, file, layout, ocr);
      all += `${NEXT_READING}${seen.text}`;
      text = check(all);
      pictures = seen.failed ? "unread" : "read";
      if (seen.failed || (text && isComplete(text))) break;
    }
  }

  return {
    text,
    pictures,
    unconfirmedSeller: sellerIsUnconfirmed ? { memberId, ...parties.seller } : null,
    sameNumber,
  };
}

function isComplete({ buyer, seller, ...facts }: InvoiceTextChecks) {
  return ![buyer, seller, facts].some((group) => Object.values(group).includes("missing"));
}

type InvoiceFile = { bytes: Uint8Array; text: string; scannedPages: number[] };

async function readFile(
  document: { storageBucket: string; storageKey: string },
  { storage, extract }: Required<Pick<Deps, "storage" | "extract">>,
): Promise<InvoiceFile | null> {
  try {
    const { body } = await storage().getObject({
      bucket: document.storageBucket,
      key: document.storageKey,
    });
    const extracted = await extract(body);
    if (extracted.status !== "read") return null;
    return { bytes: body, text: extracted.text, scannedPages: extracted.scannedPages };
  } catch (error) {
    // The review itself must stay usable when the file cannot be fetched.
    console.error("[invoice-checks] The invoice could not be read.", error);
    return null;
  }
}

type Seen = { text: string; failed: boolean };

/**
 * What was read from the last few scanned invoices. An uploaded file never changes, and the review
 * page is loaded again after every step of the review. Kept in memory only, like the page itself.
 */
const readings = new Map<string, Promise<Seen>>();
const MAX_READINGS = 20;

async function readPictures(
  documentId: string,
  { bytes, scannedPages }: InvoiceFile,
  layout: PageLayout,
  ocr: Ocr | null | undefined,
): Promise<Seen> {
  const reader = ocr === undefined ? ((await isOcrAvailable()) ? tesseract : null) : ocr;
  if (!reader) return { text: "", failed: true };

  const key = `${documentId}:${layout}`;
  const earlier = readings.get(key);
  if (earlier) return earlier;

  const reading = reader.readPages(bytes, scannedPages, { layout, markUnsure: true }).then(
    (seen: PictureText): Seen => (seen === "too_large" ? { text: "", failed: true } : seen),
    (): Seen => ({ text: "", failed: true }),
  );
  readings.set(key, reading);
  if (readings.size > MAX_READINGS) readings.delete(readings.keys().next().value!);

  const seen = await reading;
  // It may have been a busy moment: the next look tries again.
  if (seen.failed) readings.delete(key);
  return seen;
}

async function findSameNumber(
  db: Prisma.TransactionClient,
  input: { invoiceId: string; memberId: string; invoiceNumber: string },
): Promise<InvoiceWithSameNumber[]> {
  const key = invoiceNumberKey(input.invoiceNumber);
  const others = await db.contractorInvoice.findMany({
    where: { id: { not: input.invoiceId }, status: { not: "DELETED" } },
    select: { id: true, invoiceNumber: true },
  });
  const ids = others
    .filter((other) => invoiceNumberKey(other.invoiceNumber) === key)
    .map((other) => other.id);
  if (ids.length === 0) return [];

  const same = await db.contractorInvoice.findMany({
    where: { id: { in: ids } },
    orderBy: { createdAt: "desc" },
    select: {
      timesheet: {
        select: {
          id: true,
          periodStart: true,
          contractorMemberId: true,
          contractor: { select: { displayName: true } },
        },
      },
    },
  });

  return same.map(({ timesheet }) => ({
    timesheetId: timesheet.id,
    contractorName: timesheet.contractor.displayName,
    periodStart: formatDateOnly(timesheet.periodStart),
    sameContractor: timesheet.contractorMemberId === input.memberId,
  }));
}
