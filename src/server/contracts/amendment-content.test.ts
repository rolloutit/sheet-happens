import { describe, expect, it } from "vitest";

import {
  contractFieldKeys,
  fillGaps,
  inlinesToText,
  listGaps,
  mapInlines,
  type ContractContent,
  type ContractDetails,
} from "@/src/lib/contracts";

import { buildAmendmentContent } from "./amendment-content";
import { parseEditedContent } from "./content-schema";
import { amendmentDetails, amendmentValues } from "./test-support";

const plain = (value: string) => value.replaceAll(/[\u00a0\u202f]/g, " ");
const clauses = (content: ContractContent) =>
  content.blocks.flatMap((block) =>
    block.type === "numberedList"
      ? block.items.map((item) => plain(inlinesToText(item.content, amendmentValues, "hu")))
      : [],
  );

describe("the text of an amendment", () => {
  it("states both salaries, the new one in words too, and the first day", () => {
    const [salary, effective] = clauses(buildAmendmentContent(amendmentDetails));
    expect(salary).toBe(
      "A felek a 2024. május 6. napján kelt munkaszerződést úgy módosítják, hogy a Munkavállaló havi bruttó 310 000 HUF összegű alapbére havi bruttó 345 000 HUF, azaz háromszáznegyvenötezer forint összegre változik.",
    );
    expect(effective).toBe("A módosítás 2027. február 1. napjától hatályos.");
  });

  it("names the rule it is based on, and leaves a copy with the employee", () => {
    const content = buildAmendmentContent(amendmentDetails);
    expect(JSON.stringify(content)).toContain("2012. évi I. törvény 58. §-a alapján");
    expect(clauses(content).at(-1)).toContain("legalább egy a Munkavállalóé");
  });

  it("waits for every detail the form asks for, and for nothing else", () => {
    const bare: ContractDetails = {};
    const empty = buildAmendmentContent(bare);
    expect(listGaps(empty).sort()).toEqual([...contractFieldKeys("amendment")].sort());

    const filled = fillGaps(empty, amendmentDetails, "hu");
    expect(filled).toEqual(buildAmendmentContent(amendmentDetails));
    expect(JSON.stringify(filled)).toContain("123 456 788");
  });

  it("cannot be saved without the amount in words, or without the earlier salary", () => {
    const content = buildAmendmentContent(amendmentDetails);
    const without = (key: string) =>
      mapInlines(content, (inlines) =>
        inlines.filter((item) => item.type !== "value" || item.key !== key),
      );
    expect(parseEditedContent(content, "amendment", true)).toEqual(content);
    expect(() => parseEditedContent(without("feeInWords"), "amendment", true)).toThrow(
      "value_missing",
    );
    expect(() => parseEditedContent(without("previousFee"), "amendment", true)).toThrow("conflict");
  });
});
