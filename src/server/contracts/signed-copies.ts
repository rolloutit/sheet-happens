import { createHash, randomUUID } from "node:crypto";

import { SIGNED_COPY_MAX_BYTES } from "@/src/lib/contracts";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";

import {
  audit,
  fromIsoDay,
  inTransaction,
  type ActorContext,
  type ContractDeps,
  type ContractTx,
} from "./db";
import { ContractError } from "./errors";
import {
  auditOf,
  buildReference,
  findOrder,
  lockTarget,
  nextVersion,
  payColumns,
  voidUnsignedVersions,
  type OrderTarget,
} from "./orders";

type SignedCopyDeps = ContractDeps & { storage?: ObjectStorage };

/**
 * Files the signed PDF: on an order made here, or on its own for one that was made elsewhere. The
 * file is not read, so the admin has to say that its amount and date are the app's.
 */
export async function uploadSignedOrder(
  input: {
    target: { documentId: string } | OrderTarget;
    file: { bytes: Buffer };
    amountConfirmed: boolean;
    today: string;
  },
  actor: ActorContext,
  deps: SignedCopyDeps = {},
): Promise<{ id: string }> {
  if (!input.amountConfirmed) throw new ContractError("not_confirmed");
  const { bytes } = input.file;
  if (bytes.byteLength > SIGNED_COPY_MAX_BYTES) throw new ContractError("file_size");
  // By its content: a renamed Word file would be a signed copy nobody can open.
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new ContractError("file_type");

  const now = deps.now ?? new Date();
  const storage = deps.storage ?? getObjectStorage();
  const checksumSha256 = createHash("sha256").update(bytes).digest("hex");
  const contentType = "application/pdf";
  const ref = await storage.putObject({
    // No name in the key: keys end up in storage logs.
    key: `contracts/orders/${randomUUID()}.pdf`,
    body: bytes,
    contentType,
    byteSize: bytes.byteLength,
    checksumSha256,
  });

  try {
    return await inTransaction(deps, async (tx) => {
      const order =
        "documentId" in input.target
          ? await finishedOrder(tx, input.target.documentId)
          : await uploadedOrder(tx, input.target, input.today, actor);
      const document = await tx.document.create({
        data: {
          type: "SUBCONTRACTOR_ORDER",
          status: "AVAILABLE",
          ownerMemberId: order.memberId,
          storageBucket: ref.bucket,
          storageKey: ref.key,
          originalFilename: `${order.reference}-signed.pdf`,
          contentType,
          byteSize: BigInt(bytes.byteLength),
          checksumSha256,
          uploadedByMemberId: actor.actorMemberId,
          createdAt: now,
        },
        select: { id: true },
      });
      await tx.contractDocument.update({
        where: { id: order.id },
        data: { status: "SIGNED", signedAt: now, signedDocumentId: document.id },
        select: { id: true },
      });
      await voidUnsignedVersions(tx, order);
      await audit(tx, actor, {
        action: "contract_document.signed_copy_uploaded",
        targetType: "contract_document",
        targetId: order.id,
        after: { ...auditOf(order), documentId: document.id },
      });
      return { id: order.id };
    });
  } catch (error) {
    await storage.deleteObject(ref).catch(() => undefined);
    throw error;
  }
}

/** Takes back a wrong file. The order waits for its signature again, or goes if it was only a file. */
export async function removeSignedCopy(
  documentId: string,
  actor: ActorContext,
  deps: SignedCopyDeps = {},
) {
  const now = deps.now ?? new Date();
  const removed = await inTransaction(deps, async (tx) => {
    const order = await findOrder(tx, documentId);
    if (order.status !== "SIGNED" || !order.signedDocumentId) {
      throw new ContractError("wrong_status");
    }
    if (order.contentHu) {
      await tx.contractDocument.update({
        where: { id: order.id },
        data: { status: "DOWNLOADED", signedAt: null, signedDocumentId: null },
        select: { id: true },
      });
    } else {
      await tx.contractDocument.delete({ where: { id: order.id } });
    }
    const file = await tx.document.update({
      where: { id: order.signedDocumentId },
      data: { status: "DELETED", deletedAt: now, deletedByMemberId: actor.actorMemberId },
      select: { storageBucket: true, storageKey: true },
    });
    await audit(tx, actor, {
      action: "contract_document.signed_copy_removed",
      targetType: "contract_document",
      targetId: order.id,
      before: { ...auditOf(order), documentId: order.signedDocumentId },
    });
    return { bucket: file.storageBucket, key: file.storageKey };
  });

  await (deps.storage ?? getObjectStorage()).deleteObject(removed).catch(() => undefined);
}

/** A link that works for a few minutes. Every one of them is in the audit log. */
export async function createSignedCopyReadUrl(
  documentId: string,
  actor: ActorContext,
  deps: SignedCopyDeps = {},
) {
  return inTransaction(deps, async (tx) => {
    const order = await findOrder(tx, documentId);
    const file = order.signedDocumentId
      ? await tx.document.findFirst({
          where: { id: order.signedDocumentId, status: "AVAILABLE", deletedAt: null },
          select: { id: true, storageBucket: true, storageKey: true, originalFilename: true },
        })
      : null;
    if (!file) throw new ContractError("not_found");

    const url = await (deps.storage ?? getObjectStorage()).getSignedReadUrl({
      bucket: file.storageBucket,
      key: file.storageKey,
      responseContentDisposition: `attachment; filename="${file.originalFilename.replaceAll(/[\r\n"]/g, "_")}"`,
    });
    await audit(tx, actor, {
      action: "contract_document.signed_copy_downloaded",
      targetType: "contract_document",
      targetId: order.id,
      after: { documentId: file.id },
    });
    return url;
  });
}

async function finishedOrder(tx: ContractTx, documentId: string) {
  const order = await findOrder(tx, documentId);
  await tx.$queryRaw`SELECT id FROM contract_documents WHERE id = ${order.id}::uuid FOR UPDATE`;
  const locked = await findOrder(tx, documentId);
  if (locked.status !== "DOWNLOADED") throw new ContractError("wrong_status");
  return locked;
}

async function uploadedOrder(
  tx: ContractTx,
  target: OrderTarget,
  today: string,
  actor: ActorContext,
) {
  const { assignment, stretch } = await lockTarget(tx, target);
  const versions = await tx.contractDocument.findMany({
    where: { projectAssignmentId: assignment.id, effectiveFrom: fromIsoDay(stretch.from) },
    select: { version: true, status: true },
  });
  if (versions.some(({ status }) => status === "SIGNED")) throw new ContractError("wrong_status");
  const version = nextVersion(versions);
  const created = await tx.contractDocument.create({
    data: {
      type: "SUBCONTRACTOR_ORDER",
      memberId: assignment.memberId,
      projectAssignmentId: assignment.id,
      version,
      reference: buildReference(assignment, stretch.from, version),
      ...payColumns({
        fee: { amount: stretch.hourlyRate, currencyCode: stretch.currencyCode },
        previousFee: stretch.previous && {
          amount: stretch.previous.hourlyRate,
          currencyCode: stretch.previous.currencyCode,
        },
        effectiveFrom: stretch.from,
        issuedOn: today,
      }),
      createdByMemberId: actor.actorMemberId,
    },
    select: { id: true },
  });
  return findOrder(tx, created.id);
}
