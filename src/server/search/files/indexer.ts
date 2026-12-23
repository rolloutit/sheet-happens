import { withAdvisoryLock } from "@/src/server/db/advisory-lock";
import { prisma } from "@/src/server/db/client";
import type { Prisma } from "@/src/server/db/generated/client";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage/object-storage";

import { extractPdfText, type ExtractedText } from "./extract";
import { INDEXED_TYPES, toFileWords, type IndexedType } from "./file-words";

/** Raise it when the stored words would come out differently: every file is then read again. */
export const EXTRACTOR_VERSION = 1;
export const MAX_ATTEMPTS = 3;
/** Long enough for an outage of the file storage to pass between two attempts. */
const RETRY_AFTER_MS = 60 * 60 * 1000;
const LOCK = { id: "6001134311443833414", name: "file-index" };

type IndexerDb = Pick<typeof prisma, "document" | "documentText">;
type Deps = {
  db?: IndexerDb;
  storage?: () => ObjectStorage;
  extract?: (bytes: Uint8Array) => Promise<ExtractedText>;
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
export function waitingDocuments(now: Date) {
  return {
    ...indexableDocuments,
    OR: [
      { text: { is: null } },
      { text: { is: { extractorVersion: { lt: EXTRACTOR_VERSION } } } },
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
  const waiting = await prisma.document.findFirst({
    where: waitingDocuments(new Date()),
    select: { id: true },
  });
  return waiting ? withAdvisoryLock(LOCK, () => indexWaitingFiles()) : null;
}

/** What is stored of files that were deleted since, or whose owner was anonymized. */
export async function deleteLeftovers(db: IndexerDb) {
  await db.documentText.deleteMany({ where: { document: { isNot: indexableDocuments } } });
}

/**
 * Reads every waiting file, one at a time, the newest first: a fresh upload does not wait for the
 * backlog. The same query is the queue, the retry and the first run over the files already there.
 */
export async function indexWaitingFiles(deps: Deps = {}) {
  const db = deps.db ?? prisma;
  const now = deps.now ?? (() => new Date());
  let indexed = 0;

  for (;;) {
    const document = await db.document.findFirst({
      where: waitingDocuments(now()),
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

async function readWords(
  document: { type: string; contentType: string; storageBucket: string; storageKey: string },
  { storage = getObjectStorage, extract = extractPdfText }: Deps,
): Promise<{ status: "READY" | "NO_TEXT" | "FAILED"; words: string; error: string | null }> {
  // A photographed sick note: finding text in a picture is a later decision.
  if (document.contentType !== "application/pdf") {
    return { status: "NO_TEXT", words: "", error: null };
  }

  let body: Uint8Array;
  try {
    const { storageBucket: bucket, storageKey: key } = document;
    ({ body } = await storage().getObject({ bucket, key }));
  } catch {
    return { status: "FAILED", words: "", error: "storage" };
  }

  const extracted = await extract(body);
  if (extracted.status === "protected") return { status: "NO_TEXT", words: "", error: "protected" };
  if (extracted.status !== "read") {
    return { status: "FAILED", words: "", error: extracted.status };
  }

  const words = toFileWords(extracted.text, document.type as IndexedType);
  return { status: words ? "READY" : "NO_TEXT", words, error: null };
}
