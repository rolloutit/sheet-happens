import { describe, expect, it } from "vitest";

import {
  contractFieldKeys,
  fillGaps,
  inlinesToText,
  listGaps,
  mapInlines,
  noticePlan,
  type ContractContent,
  type ContractDetails,
  type EmployerNoticeInput,
  type TerminationInput,
} from "@/src/lib/contracts";

import { parseEditedContent } from "./content-schema";
import { buildTerminationContent } from "./termination-content";
import { agreementInput, noticeInput, terminationDetails } from "./test-support";

const valuesOf = (input: TerminationInput) => ({
  ...{ fee: null, previousFee: null, issuedOn: input.issuedOn },
  effectiveFrom: input.kind === "employerNotice" ? noticePlan(input).lastDay : input.lastDay,
});
const plain = (value: string) => value.replaceAll(/[\u00a0\u202f]/g, " ");

/** Every clause and paragraph by its id, as it is printed. */
function textOf(input: TerminationInput, details: ContractDetails = terminationDetails) {
  const content = buildTerminationContent(details, input);
  const print = (line: { content: Parameters<typeof inlinesToText>[0] }) =>
    plain(inlinesToText(line.content, valuesOf(input), "hu"));
  return Object.fromEntries(
    content.blocks.flatMap((block) => {
      if (block.type === "numberedList") return block.items.map((item) => [item.id, print(item)]);
      return block.type === "paragraph" || block.type === "title" ? [[block.id, print(block)]] : [];
    }),
  ) as Record<string, string>;
}
const notice = (change: Partial<EmployerNoticeInput> = {}, details?: ContractDetails) =>
  textOf({ ...noticeInput, ...change }, details);

describe("the agreement", () => {
  it("ends the employment on one day, and pays within five working days of it", () => {
    const text = textOf(agreementInput);
    expect(text.intro).toContain(
      "2012. évi I. törvény (a továbbiakban: Mt.) 64. § (1) bekezdés a)",
    );
    expect(text.end).toBe(
      "A felek között 2024. február 1. napja óta fennálló munkaviszony 2027. február 28. napján szűnik meg. Ez a munkaviszony utolsó napja.",
    );
    expect(text.work).toContain("a munkaviszony utolsó napjáig a munkaszerződése szerint dolgozik");
    expect(text.settlement).toContain("a munkaviszony megszűnésétől számított ötödik munkanapon");
    expect(text.leave).toContain("időarányosan járó 4,5 munkanap szabadságot pénzben megváltja");
    expect(text.handover).toContain("Az átadás helye: a Munkáltató székhelye.");
    expect(text.copies).toContain("egy a Munkavállalóé");
  });

  it("releases somebody who stops working earlier", () => {
    const text = textOf({ ...agreementInput, lastWorkingDay: "2027-02-10" });
    expect(text.work).toBe(
      "A Munkavállaló 2027. február 10. napjáig dolgozik. A Munkáltató ezután a munkaviszony megszűnéséig felmenti a munkavégzés alól, és erre az időre távolléti díjat fizet.",
    );
  });

  it("names the place of the handover once the company has one", () => {
    const details = { ...terminationDetails, "company.handoverPlace": "Mintaváros, Raktár köz 3." };
    expect(textOf(agreementInput, details).handover).toContain(
      "Az átadás helye: Mintaváros, Raktár köz 3.",
    );
  });
});

describe("the notice", () => {
  it("says when it starts, when it ends and how much of it is without work", () => {
    const text = notice();
    expect(text.notice).toBe(
      "A felmondási idő 30 nap (Mt. 69. §), amely 2027. január 16. napján kezdődik, és 2027. február 14. napjáig tart. A munkaviszony ezen az utolsó napon szűnik meg.",
    );
    expect(text.release).toContain("2027. január 31. napjától 15 napra felmenti");
    expect(text.release).toContain("legfeljebb két részletben");
    expect(notice({ release: "whole" }).release).toContain("a felmondási idő teljes tartamára");
    expect(text.settlement).toContain("az utolsó munkában töltött naptól számított ötödik");
  });

  it("gives the reasons a paragraph each, after what they are about", () => {
    const text = notice();
    expect(text["reason-kind"]).toBe("A felmondás oka a Munkáltató működésével függ össze.");
    expect(text["reason-1"]).toMatch(/^A Munkáltató 2027\. január 4-én úgy döntött/);
    expect(text["reason-2"]).toBe("Emiatt a Munkavállaló munkaköre megszűnik.");
    expect(text["reason-other-job"]).toBeUndefined();
    expect(text["reason-grave"]).toBeUndefined();
  });

  it("tells the employee where to go and until when", () => {
    const { remedy } = notice();
    expect(remedy).toContain("harminc napon belül keresetet indíthat");
    expect(remedy).toContain("törvényszék");
    expect(remedy).toContain("513. §");
  });

  it("asks for a receipt, and for no statement about health or pregnancy", () => {
    const { receipt } = notice();
    expect(receipt).toContain("csak az átvételt igazolja");
    expect(Object.values(notice()).join(" ")).not.toMatch(/várandós|reprodukció/);
  });

  it("states the severance pay, or why there is none", () => {
    expect(notice().severance).toContain("három évnél rövidebb ideje áll fenn");
    const longer = { ...terminationDetails, "employee.employmentStart": "2017-01-15" };
    expect(notice({}, longer).severance).toBe(
      "A Munkavállalót háromhavi távolléti díjnak megfelelő összegű végkielégítés illeti meg (Mt. 77. §).",
    );
    expect(notice({ reasonCategory: "conduct" }, longer).severance).toContain(
      "nem illeti meg, mert a felmondás indoka a munkaviszonnyal kapcsolatos magatartása",
    );
  });

  it("covers what the law asks for in a special situation", () => {
    expect(notice({ situation: "nearRetirement" })["reason-other-job"]).toContain(
      "nincs a munkaköréhez szükséges",
    );
    expect(notice({ situation: "parent", otherJob: "declined" })["reason-other-job"]).toContain(
      "amelyet a Munkavállaló elutasított (Mt. 66. § (6) és (5) bekezdése)",
    );
    expect(
      notice({ situation: "nearRetirement", reasonCategory: "conduct" })["reason-grave"],
    ).toContain("Mt. 78. § (1) bekezdésében");
    expect(
      notice({ situation: "rehabilitation", reasonCategory: "health" })["reason-other-job"],
    ).toContain("Mt. 66. § (7) bekezdés");
    expect(notice({ situation: "pensioner", reason: "" })["reason-none"]).toContain(
      "Mt. 66. § (9) bekezdés",
    );
  });
});

describe.each([
  ["the agreement", agreementInput],
  ["the notice", noticeInput],
] as const)("%s", (_name, input) => {
  const empty = buildTerminationContent({}, input);
  const required = contractFieldKeys(input.kind).filter((key) => key !== "company.handoverPlace");

  it("waits for every detail the form asks for, and for nothing else", () => {
    expect(listGaps(empty).sort()).toEqual([...required].sort());
    expect(fillGaps(empty, terminationDetails, "hu")).toEqual(
      buildTerminationContent(terminationDetails, input),
    );
  });

  it("puts no full stop right after a date", () => {
    expect(Object.values(textOf(input)).join("\n")).not.toMatch(/\.\./);
  });

  it("cannot be saved without the last day or the date of the paper", () => {
    const content = buildTerminationContent(terminationDetails, input);
    const without = (key: string): ContractContent =>
      mapInlines(content, (inlines) =>
        inlines.filter((item) => item.type !== "value" || item.key !== key),
      );
    expect(parseEditedContent(content, input.kind, false)).toEqual(content);
    for (const key of ["effectiveFrom", "issuedOn"]) {
      expect(() => parseEditedContent(without(key), input.kind, false)).toThrow("value_missing");
    }
  });
});
