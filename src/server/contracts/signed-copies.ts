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
import { amendmentReference, lockAmendmentTarget, type AmendmentTarget } from "./amendments";
import { termsOf } from "./kind";
import { lockOrderTarget, orderReference, type OrderTarget } from "./orders";
import {
  auditOf,
  CONTRACT_TYPES,
  findContract,
  insertContract,
  listVersions,
  nextVersion,
  voidUnsignedVersions,
} from "./records";

type SignedCopyDeps = Omit<ContractDeps, "storage"> & { storage?: ObjectStorage };

/**
 * Files the signed PDF: on a document made here, or on its own for one that was made elsewhere. The
 * file is not read, so the admin has to say that its amount and date are the app's.
 */
export async function uploadSignedCopy(
  input: {
    target: { documentId: string } | OrderTarget | AmendmentTarget;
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
    key: `contracts/signed/${randomUUID()}.pdf`,
    body: bytes,
    contentType,
    byteSize: bytes.byteLength,
    checksumSha256,
  });

  try {
    return await inTransaction(deps, async (tx) => {
      const contract =
        "documentId" in input.target
          ? await finishedContract(tx, input.target.documentId)
          : await uploadedContract(tx, input.target, input.today, actor);
      const document = await tx.document.create({
        data: {
          type: CONTRACT_TYPES[contract.kind],
          status: "AVAILABLE",
          ownerMemberId: contract.memberId,
          storageBucket: ref.bucket,
          storageKey: ref.key,
          originalFilename: `${contract.reference}-signed.pdf`,
          contentType,
          byteSize: BigInt(bytes.byteLength),
          checksumSha256,
          uploadedByMemberId: actor.actorMemberId,
          createdAt: now,
        },
        select: { id: true },
      });
      await tx.contractDocument.update({
        where: { id: contract.id },
        data: { status: "SIGNED", signedAt: now, signedDocumentId: document.id },
        select: { id: true },
      });
      await voidUnsignedVersions(tx, contract);
      await audit(tx, actor, {
        action: "contract_document.signed_copy_uploaded",
        targetType: "contract_document",
        targetId: contract.id,
        after: { ...auditOf(contract), documentId: document.id },
      });
      return { id: contract.id };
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
    const contract = await findContract(tx, documentId);
    if (contract.status !== "SIGNED" || !contract.signedDocumentId) {
      throw new ContractError("wrong_status");
    }
    if (contract.contentHu) {
      await tx.contractDocument.update({
        where: { id: contract.id },
        data: { status: "DOWNLOADED", signedAt: null, signedDocumentId: null },
        select: { id: true },
      });
    } else {
      await tx.contractDocument.delete({ where: { id: contract.id } });
    }
    const file = await tx.document.update({
      where: { id: contract.signedDocumentId },
      data: { status: "DELETED", deletedAt: now, deletedByMemberId: actor.actorMemberId },
      select: { storageBucket: true, storageKey: true },
    });
    await audit(tx, actor, {
      action: "contract_document.signed_copy_removed",
      targetType: "contract_document",
      targetId: contract.id,
      before: { ...auditOf(contract), documentId: contract.signedDocumentId },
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
    const contract = await findContract(tx, documentId);
    const file = contract.signedDocumentId
      ? await tx.document.findFirst({
          where: { id: contract.signedDocumentId, status: "AVAILABLE", deletedAt: null },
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
      targetId: contract.id,
      after: { documentId: file.id },
    });
    return url;
  });
}

async function finishedContract(tx: ContractTx, documentId: string) {
  const contract = await findContract(tx, documentId);
  await tx.$queryRaw`SELECT id FROM contract_documents WHERE id = ${contract.id}::uuid FOR UPDATE`;
  const locked = await findContract(tx, documentId);
  if (locked.status !== "DOWNLOADED") throw new ContractError("wrong_status");
  return locked;
}

async function uploadedContract(
  tx: ContractTx,
  target: OrderTarget | AmendmentTarget,
  today: string,
  actor: ActorContext,
) {
  const { identity, stretch, referenceOf } = await lockTarget(tx, target);
  const versions = await listVersions(tx, {
    ...identity,
    effectiveFrom: fromIsoDay(stretch.from),
  });
  if (versions.some(({ status }) => status === "SIGNED")) throw new ContractError("wrong_status");
  const version = nextVersion(versions);
  const reference = referenceOf(version);
  const created = await insertContract(
    tx,
    { ...identity, terms: termsOf(stretch), version, reference, issuedOn: today, content: null },
    actor,
  );
  return findContract(tx, created.id);
}

async function lockTarget(tx: ContractTx, target: OrderTarget | AmendmentTarget) {
  if ("assignmentId" in target) {
    const { assignment, stretch } = await lockOrderTarget(tx, target);
    const { id: projectAssignmentId, memberId } = assignment;
    return {
      identity: { kind: "order" as const, memberId, projectAssignmentId },
      stretch,
      referenceOf: (version: number) => orderReference(assignment, stretch.from, version),
    };
  }
  const { member, stretch } = await lockAmendmentTarget(tx, target);
  return {
    identity: { kind: "amendment" as const, memberId: member.id, projectAssignmentId: null },
    stretch,
    referenceOf: (version: number) => amendmentReference(member, stretch.from, version),
  };
}
