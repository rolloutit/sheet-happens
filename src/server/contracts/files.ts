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
import { findOrder, storedValues } from "./orders";
import { printContract } from "./printed";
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
 * One finished order in one language as a file. Made on every download from the closed text, so there
 * is no second copy to keep or to delete. A draft has no file.
 */
export async function createOrderFile(
  input: { documentId: string; language: ContractLanguage; format: ContractFormat },
  actor: ActorContext,
  deps: FileDeps = {},
) {
  const tx = deps.tx ?? prisma;
  const order = await findOrder(tx, input.documentId);
  const { language, format } = input;
  const content = parseStoredContent(language === "hu" ? order.contentHu : order.contentEn);
  if (!content) throw new ContractError("not_found");
  if (order.status !== "DOWNLOADED" && order.status !== "SIGNED") {
    throw new ContractError("wrong_status");
  }

  const contract = printContract({
    content,
    language,
    values: storedValues(order),
    reference: order.reference,
  });
  const filename = `${order.reference}-${language}.${format}`;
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
    targetId: order.id,
    after: { language, format, version: order.version },
  });
  return { filename, contentType: CONTENT_TYPES[format], bytes };
}
