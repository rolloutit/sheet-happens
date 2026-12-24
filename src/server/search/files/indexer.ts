import { withAdvisoryLock } from "@/src/server/db/advisory-lock";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage/object-storage";

import { extractPdfText, type ExtractedText } from "./extract";
import { INDEXED_TYPES, toFileWords, type IndexedType } from "./file-words";
import { isOcrAvailable, tesseract, type Ocr } from "./ocr";

/** Raise it when the stored words would come out differently: every file is then read again. */
export const EXTRACTOR_VERSION = 2;
export const MAX_ATTEMPTS = 3;
/** Long enough for an outage of the file storage to pass between two attempts. */
const RETRY_AFTER_MS = 60 * 60 * 1000;
/** The file has a picture that this machine could not read. It is read again by one that can. */
const OCR_UNAVAILABLE = "ocr_unavailable";
const LOCK = { id: "6001134311443833414", name: "file-index" };

type IndexerDb = Pick<typeof prisma, "document" | "documentText">;
type Deps = {
  db?: IndexerDb;
  storage?: () => ObjectStorage;
  extract?: (bytes: Uint8Array) => Promise<ExtractedText>;
  /** `null` where pictures cannot be read. */
  ocr?: Ocr | null;
  now?: () => Date;
};

/** Files that may be searched. An anonymized member's may not: the text inside still names them. */
export const indexableDocuments = {
  type: { in: [...INDEXED_TYPES] },
  status: "AVAILABLE",
  deletedAt: null,
  owner: { is: { anonymizedAt: null } },
} satisfies Prisma.DocumentWhereInput;

/** The indexable files with nothing stored yet, or with something to do again. */
export function waitingDocuments(now: Date, { canReadPictures }: { canReadPictures: boolean }) {
  return {
    ...indexableDocuments,
    OR: [
      { text: { is: null } },
      { text: { is: { extractorVersion: { lt: EXTRACTOR_VERSION } } } },
      ...(canReadPictures ? [{ text: { is: { error: OCR_UNAVAILABLE } } }] : []),
      {
        text: {
          is: {
            status: "FAILED",
            attempts: { lt: MAX_ATTEMPTS },
            updatedAt: { lt: new Date(now.getTime() - RETRY_AFTER_MS) },
          },
        },
      },
    ],
  } satisfies Prisma.DocumentWhereInput;
}

/** One run of the background job: nothing to do costs one query and no lock. */
export async function runFileIndexer() {
  await deleteLeftovers(prisma);
  const canReadPictures = await isOcrAvailable();
  const waiting = await prisma.document.findFirst({
    where: waitingDocuments(new Date(), { canReadPictures }),
    select: { id: true },
  });
  return waiting
    ? withAdvisoryLock(LOCK, () => indexWaitingFiles({ ocr: canReadPictures ? tesseract : null }))
    : null;
}

/** What is stored of files that were deleted since, or whose owner was anonymized. */
export async function deleteLeftovers(db: IndexerDb) {
  await db.documentText.deleteMany({ where: { document: { isNot: indexableDocuments } } });
}

/**
 * Reads every waiting file, one at a time, the newest first: a fresh upload does not wait for the
 * backlog. The same query is the queue, the retry and the first run over the files already there.
 */
export async function indexWaitingFiles(deps: Deps) {
  const db = deps.db ?? prisma;
  const now = deps.now ?? (() => new Date());
  let indexed = 0;

  for (;;) {
    const document = await db.document.findFirst({
      where: waitingDocuments(now(), { canReadPictures: Boolean(deps.ocr) }),
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: {
        id: true,
        type: true,
        contentType: true,
        storageBucket: true,
        storageKey: true,
        text: { select: { attempts: true, extractorVersion: true } },
      },
    });
    if (!document) return { indexed };

    // Counted before it is read: a file that takes the app down with it would otherwise be the first
    // one again after every restart.
    const again = document.text?.extractorVersion === EXTRACTOR_VERSION;
    const attempt = {
      status: "FAILED" as const,
      error: "interrupted",
      extractorVersion: EXTRACTOR_VERSION,
      attempts: again ? document.text!.attempts + 1 : 1,
      updatedAt: now(),
    };
    await db.documentText.upsert({
      where: { documentId: document.id },
      create: { documentId: document.id, ...attempt },
      update: attempt,
    });

    const result = await readWords(document, deps);
    // Nothing is stored of a file that was deleted while it was being read.
    const { count } = await db.documentText.updateMany({
      where: { documentId: document.id, document: { is: indexableDocuments } },
      data: { ...result, updatedAt: now() },
    });
    indexed += count;
  }
}

type Result = { status: "READY" | "NO_TEXT" | "FAILED"; words: string; error: string | null };

async function readWords(
  document: { type: string; contentType: string; storageBucket: string; storageKey: string },
  { storage = getObjectStorage, extract = extractPdfText, ocr = null }: Deps,
): Promise<Result> {
  const without = (status: "NO_TEXT" | "FAILED", error: string): Result => ({
    ...{ status, words: "", error },
  });
  const isPdf = document.contentType === "application/pdf";
  if (!isPdf && !ocr) return without("NO_TEXT", OCR_UNAVAILABLE);

  let body: Uint8Array;
  try {
    const { storageBucket: bucket, storageKey: key } = document;
    ({ body } = await storage().getObject({ bucket, key }));
  } catch {
    return without("FAILED", "storage");
  }

  const written = isPdf ? await extract(body) : null;
  if (written?.status === "protected") return without("NO_TEXT", "protected");
  if (written && written.status !== "read") return without("FAILED", written.status);

  const pages = written?.scannedPages ?? [];
  const seen = !written
    ? await ocr!.readPhoto(body)
    : pages.length > 0 && ocr
      ? await ocr.readPages(body, pages)
      : null;
  if (seen === "too_large") return without("NO_TEXT", "too_large");

  const words = toFileWords(written?.text ?? "", document.type as IndexedType, seen?.text);
  // Said of a file with words too: what could not be read is missing from them.
  const error = seen?.failed ? "ocr" : pages.length > 0 && !ocr ? OCR_UNAVAILABLE : null;
  if (words) return { status: "READY", words, error };
  return error === "ocr" ? without("FAILED", error) : { status: "NO_TEXT", words, error };
}
