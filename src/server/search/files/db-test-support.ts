/** For the tests that need everyone to have a file: `files.db.test.ts`, `file-access.db.test.ts`. */
import { expect, vi } from "vitest";

import type { Prisma } from "@/src/server/db/generated/client";
import { prisma } from "@/src/server/db/client";
import { buildSyntheticPdf } from "@/src/server/payslips/synthetic-payslip-pdf";
import type { ObjectStorage } from "@/src/server/storage/object-storage";

import type { IndexedType } from "./file-words";

export type Tx = Prisma.TransactionClient;

/** Runs against the seeded database and leaves nothing behind. */
export async function rolledBack(work: (tx: Tx) => Promise<void>) {
  const done = new Error("Nothing of this stays in the database.");
  await expect(
    prisma.$transaction(
      async (tx) => {
        await work(tx);
        throw done;
      },
      { timeout: 60_000 },
    ),
  ).rejects.toBe(done);
}

/** A storage that holds a one-page PDF per key. */
export function storageWith(textOf: (key: string) => string) {
  const getObject = vi.fn(async ({ bucket, key }: { bucket: string; key: string }) => {
    const body = Buffer.from(buildSyntheticPdf([{ text: textOf(key), x: 72, y: 720 }]));
    return { bucket, key, body, contentType: "application/pdf", byteSize: body.byteLength };
  });
  return { storage: () => ({ getObject }) as unknown as ObjectStorage, getObject };
}

export function addDocument(
  tx: Tx,
  ownerMemberId: string,
  type: IndexedType,
  contentType?: string,
) {
  return tx.document.create({
    data: {
      type,
      status: "AVAILABLE",
      ownerMemberId,
      uploadedByMemberId: ownerMemberId,
      storageBucket: "test",
      storageKey: `test/${type}/${ownerMemberId}`,
      originalFilename: "file.pdf",
      contentType: contentType ?? "application/pdf",
      byteSize: 1n,
    },
  });
}

export async function addPayslip(tx: Tx, memberId: string) {
  const { id: documentId } = await addDocument(tx, memberId, "PAYSLIP");
  const periodStart = new Date("2020-01-01");
  await tx.payslip.create({
    data: { employeeMemberId: memberId, documentId, periodStart, periodEnd: periodStart },
  });
  return documentId;
}

/** Beside the seeded invoices: a payslip and a sick note for every employee, a proof for everyone. */
export async function addFilesForEveryone(tx: Tx) {
  const members = await tx.member.findMany({ orderBy: { email: "asc" } });

  for (const { id: memberId, currentProfile } of members) {
    if (currentProfile === "EMPLOYEE") {
      await addPayslip(tx, memberId);
      const { id: attachmentDocumentId } = await addDocument(tx, memberId, "SICK_NOTE");
      const date = new Date("2020-01-06");
      await tx.leave.create({
        data: {
          ...{ memberId, type: "SICK", startDate: date, endDate: date },
          ...{ attachmentDocumentId, createdByMemberId: memberId },
        },
      });
    }

    const entry = await tx.timeEntry.findFirst({ where: { memberId } });
    if (!entry) continue;
    const { id: proofDocumentId } = await addDocument(tx, memberId, "HOURS_PROOF");
    const periodStart = new Date("2020-01-01");
    await tx.monthlyHourDeclaration.create({
      data: {
        ...{ memberId, projectId: entry.projectId, timeEntryId: entry.id, proofDocumentId },
        projectAssignmentId: entry.projectAssignmentId,
        ...{ periodStart, periodEnd: periodStart, minutes: 60, note: "", timezone: "UTC" },
      },
    });
  }

  return members;
}
