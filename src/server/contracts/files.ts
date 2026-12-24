import type { ContractLanguage } from "@/src/lib/contracts";
import { prisma } from "@/src/server/db/client";
import {
  renderTypstDocument,
  TypstRenderError,
  type RenderTypstDocumentInput,
} from "@/src/server/pdf";

import { parseStoredContent } from "./content-schema";
import { audit, type ActorContext, type ContractDeps } from "./db";
import { ContractError } from "./errors";
import { printContract } from "./printed";
import { findContract, storedValues } from "./records";
import { renderContractWord } from "./word";

export type ContractFormat = "docx" | "pdf";

const CONTENT_TYPES: Record<ContractFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

type FileDeps = ContractDeps & {
  renderPdf?: (input: RenderTypstDocumentInput) => Promise<Buffer>;
};

/**
 * One finished document in one language as a file. Made on every download from the closed text, so
 * there is no second copy to keep or to delete. A draft has no file.
 */
export async function createContractFile(
  input: { documentId: string; language: ContractLanguage; format: ContractFormat },
  actor: ActorContext,
  deps: FileDeps = {},
) {
  const tx = deps.tx ?? prisma;
  const record = await findContract(tx, input.documentId);
  const { language, format } = input;
  const content = parseStoredContent(language === "hu" ? record.contentHu : record.contentEn);
  if (!content) throw new ContractError("not_found");
  if (record.status !== "DOWNLOADED" && record.status !== "SIGNED") {
    throw new ContractError("wrong_status");
  }

  const contract = printContract({
    content,
    language,
    values: storedValues(record),
    reference: record.reference,
  });
  const { reference } = record;
  // An amendment has one language only, so naming it would say nothing.
  const filename =
    record.kind === "order" ? `${reference}-${language}.${format}` : `${reference}.${format}`;
  const bytes =
    format === "docx"
      ? await renderContractWord(contract)
      : await (deps.renderPdf ?? renderTypstDocument)({
          template: "contract",
          data: contract,
          filename,
        }).catch((error: unknown) => {
          if (error instanceof TypstRenderError) {
            throw new ContractError("render_failed", { cause: error });
          }
          throw error;
        });

  await audit(tx, actor, {
    action: "contract_document.downloaded",
    targetType: "contract_document",
    targetId: record.id,
    after: { language, format, version: record.version },
  });
  return { filename, contentType: CONTENT_TYPES[format], bytes };
}
