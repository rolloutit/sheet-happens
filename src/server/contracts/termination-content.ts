import {
  contractField,
  formatContractDetail,
  needsGraveConduct,
  needsOtherJob,
  noticePlan,
  reasonLines,
  severanceOf,
  text,
  type ContractBlock,
  type ContractContent,
  type ContractDetails,
  type ContractFieldKey,
  type EmployerNoticeInput,
  type Inline,
  type Line,
  type MutualTerminationInput,
  type ReasonCategory,
  type Severance,
  type TerminationInput,
} from "@/src/lib/contracts";
import { formatDateLabel } from "@/src/lib/formatting";

/**
 * The papers that end an employment, in Hungarian only: the agreement of the two parties and the
 * employer's notice. The law behind each sentence is the Labour Code (2012. évi I. törvény) as in
 * force in December 2026; docs/employment-termination.md lists it clause by clause.
 *
 * A Hungarian date ends in a full stop, so none of the sentences puts one right after a date.
 */
export function buildTerminationContent(
  details: ContractDetails,
  input: TerminationInput,
): ContractContent {
  return {
    version: 1,
    blocks:
      input.kind === "mutualTermination"
        ? agreementBlocks(details, input)
        : noticeBlocks(details, input),
  };
}

const LAW = "a munka törvénykönyvéről szóló 2012. évi I. törvény (a továbbiakban: Mt.)";
const LAST_DAY: Inline = { type: "value", key: "effectiveFrom" };

function agreementBlocks(details: ContractDetails, input: MutualTerminationInput): ContractBlock[] {
  const detail = detailOf(details);
  const worksToTheEnd = input.lastWorkingDay === input.lastDay;

  return [
    title("Munkaviszony megszüntetése közös megegyezéssel"),
    paragraph(
      "intro",
      text(
        `Az alábbi Munkáltató és Munkavállaló a közöttük fennálló munkaviszonyt ${LAW} 64. § (1) bekezdés a) pontja alapján, közös megegyezéssel, a lent írt pontok szerint megszünteti.`,
      ),
    ),
    parties(details),
    {
      type: "numberedList",
      id: "clauses",
      items: [
        line(
          "end",
          text("A felek között "),
          detail("employee.employmentStart"),
          text(" napja óta fennálló munkaviszony "),
          LAST_DAY,
          text(" napján szűnik meg. Ez a munkaviszony utolsó napja."),
        ),
        worksToTheEnd
          ? line(
              "work",
              text(
                "A Munkavállaló a munkaviszony utolsó napjáig a munkaszerződése szerint dolgozik, és erre az időre a munkabére megilleti.",
              ),
            )
          : line(
              "work",
              text(
                `A Munkavállaló ${day(input.lastWorkingDay)} napjáig dolgozik. A Munkáltató ezután a munkaviszony megszűnéséig felmenti a munkavégzés alól, és erre az időre távolléti díjat fizet.`,
              ),
            ),
        line(
          "settlement",
          text(
            "A Munkáltató legkésőbb a munkaviszony megszűnésétől számított ötödik munkanapon kifizeti a Munkavállaló munkabérét és egyéb járandóságait, és kiadja a munkaviszonyra vonatkozó szabályban és egyéb jogszabályokban előírt igazolásokat (Mt. 80. § (2) bekezdés).",
          ),
        ),
        leaveClause(input.leaveDays),
        handoverClause(details),
        line(
          "severance",
          text(
            "Mivel a munkaviszony közös megegyezéssel szűnik meg, a Munkavállalót az Mt. alapján nem illeti meg felmondási idő és végkielégítés.",
          ),
        ),
        line(
          "claims",
          text(
            "A felek kijelentik, hogy az e megállapodásban vállaltak teljesítése után a munkaviszonyból eredően nincs egymással szemben további, általuk ismert követelésük. Ez a kijelentés nem érinti azokat az igényeket, amelyekről jogszabály szerint nem lehet érvényesen lemondani.",
          ),
        ),
        line(
          "will",
          text(
            "A felek kijelentik, hogy a megállapodás tartalmát volt idejük átgondolni, és azt önként, befolyástól mentesen kötik meg.",
          ),
        ),
        line(
          "copies",
          text(
            "Ez a megállapodás két egyező példányban készült, amelyekből egy a Munkáltatóé, egy a Munkavállalóé. Módosítani csak írásban lehet, az itt nem szabályozott kérdésekben az Mt. az irányadó. A felek elolvasták, megértették, és mint akaratukkal mindenben megegyezőt aláírják.",
          ),
        ),
      ],
    },
    issued(details),
    signatures(details),
  ];
}

const REASON_INTRO: Record<ReasonCategory, string> = {
  operation: "A felmondás oka a Munkáltató működésével függ össze.",
  conduct: "A felmondás oka a Munkavállaló munkaviszonnyal kapcsolatos magatartása.",
  ability: "A felmondás oka a Munkavállaló képessége, amely nem függ össze egészségi okkal.",
  health: "A felmondás oka a Munkavállaló egészségi okkal összefüggő képessége.",
};

const NO_SEVERANCE: Record<NonNullable<Severance["reason"]>, string> = {
  pensioner: "mert a felmondás közlésekor nyugdíjasnak minősül (Mt. 77. § (5) bekezdés a) pont)",
  conduct:
    "mert a felmondás indoka a munkaviszonnyal kapcsolatos magatartása (Mt. 77. § (5) bekezdés b) pont)",
  ability:
    "mert a felmondás indoka a nem egészségi okkal összefüggő képessége (Mt. 77. § (5) bekezdés b) pont)",
  shortService:
    "mert a munkaviszonya a felmondás közlésekor három évnél rövidebb ideje áll fenn (Mt. 77. § (3) bekezdés)",
};

const MONTHS = ["", "egy", "két", "három", "négy", "öt", "hat", "hét", "nyolc", "kilenc"];

function noticeBlocks(details: ContractDetails, input: EmployerNoticeInput): ContractBlock[] {
  const detail = detailOf(details);
  const plan = noticePlan(input);
  const severance = severanceOf(input, details["employee.employmentStart"] ?? input.issuedOn);

  return [
    title("Munkáltatói felmondás"),
    paragraph(
      "intro",
      text(
        `A Munkáltató az alábbi Munkavállaló határozatlan idejű munkaviszonyát ${LAW} 64. § (1) bekezdés b) pontja alapján felmondással megszünteti.`,
      ),
    ),
    parties(details),
    {
      type: "numberedList",
      id: "clauses",
      items: [
        line(
          "start",
          text("A Munkavállaló munkaviszonya "),
          detail("employee.employmentStart"),
          text(" napja óta áll fenn a Munkáltatónál."),
        ),
        line(
          "notice",
          text(
            `A felmondási idő ${input.noticeDays} nap (Mt. 69. §), amely ${day(input.noticeFrom)} napján kezdődik, és `,
          ),
          LAST_DAY,
          text(" napjáig tart. A munkaviszony ezen az utolsó napon szűnik meg."),
        ),
        line(
          "release",
          text(
            input.release === "whole"
              ? "A Munkáltató a Munkavállalót a felmondási idő teljes tartamára felmenti a munkavégzés alól. Erre az időre a Munkavállalót távolléti díj illeti meg (Mt. 70. §)."
              : `A Munkáltató a Munkavállalót a felmondási idő felére, ${day(plan.releasedFrom)} napjától ${plan.releaseDays} napra felmenti a munkavégzés alól. Erre az időre a Munkavállalót távolléti díj illeti meg. Ha a Munkavállaló más beosztást kér, a felmentést a kívánságának megfelelően, legfeljebb két részletben kell megadni (Mt. 70. §).`,
          ),
        ),
        line(
          "settlement",
          text(
            "A Munkáltató legkésőbb az utolsó munkában töltött naptól számított ötödik munkanapon kifizeti a Munkavállaló munkabérét és egyéb járandóságait, és kiadja a munkaviszonyra vonatkozó szabályban és egyéb jogszabályokban előírt igazolásokat (Mt. 80. § (2) bekezdés).",
          ),
        ),
        leaveClause(input.leaveDays),
        line(
          "severance",
          text(
            severance.reason
              ? `A Munkavállalót végkielégítés nem illeti meg, ${NO_SEVERANCE[severance.reason]}.`
              : `A Munkavállalót ${MONTHS[severance.months]}havi távolléti díjnak megfelelő összegű végkielégítés illeti meg (Mt. 77. §).`,
          ),
        ),
        handoverClause(details),
      ],
    },
    heading("reason-heading", "Indokolás"),
    ...reasonBlocks(input),
    heading("remedy-heading", "Tájékoztatás a jogorvoslatról"),
    paragraph(
      "remedy",
      text(
        "Ha a Munkavállaló a felmondást jogellenesnek tartja, a közlésétől számított harminc napon belül keresetet indíthat a Munkáltató ellen (Mt. 287. § (1) bekezdés b) pont). A keresetlevelet a Munkáltató székhelye szerint illetékes törvényszéken kell előterjeszteni. A Munkavállaló választhatja helyette a belföldi lakóhelye, ennek hiányában a belföldi tartózkodási helye szerint, vagy a huzamos munkavégzésének helye szerint illetékes törvényszéket is (a polgári perrendtartásról szóló 2016. évi CXXX. törvény 513. §).",
      ),
    ),
    issued(details),
    heading("receipt-heading", "Átvételi elismervény"),
    paragraph(
      "receipt",
      text(
        "A felmondás egy aláírt, eredeti példányát átvettem. Az aláírásom csak az átvételt igazolja, azt nem, hogy a felmondással egyetértek. Az átvétel napja: ____________________",
      ),
    ),
    signatures(details),
  ];
}

function reasonBlocks(input: EmployerNoticeInput): ContractBlock[] {
  const written = reasonLines(input.reason);
  if (written.length === 0) {
    return [
      paragraph(
        "reason-none",
        text(
          "A Munkáltató a felmondást nem indokolja, mert a Munkavállaló nyugdíjasnak minősül (Mt. 66. § (9) bekezdés).",
        ),
      ),
    ];
  }
  return [
    paragraph("reason-kind", text(REASON_INTRO[input.reasonCategory])),
    ...written.map((part, index) => paragraph(`reason-${index + 1}`, text(part))),
    ...(needsGraveConduct(input)
      ? [
          paragraph(
            "reason-grave",
            text(
              `A Munkáltató megállapítja, hogy a fenti magatartás az Mt. 78. § (1) bekezdésében meghatározott oknak minősül, ezért a felmondás az Mt. 66. § ${protectionClause(input, "(4)")} alapján is megengedett.`,
            ),
          ),
        ]
      : []),
    ...(needsOtherJob(input) ? [paragraph("reason-other-job", text(otherJobText(input)))] : []),
  ];
}

function otherJobText(input: EmployerNoticeInput) {
  if (input.situation === "rehabilitation") {
    return input.otherJob === "declined"
      ? "A Munkavállaló az eredeti munkakörében nem foglalkoztatható tovább, az állapotának egészségi szempontból megfelelő, felajánlott munkakört pedig alapos ok nélkül nem fogadta el (Mt. 66. § (7) bekezdés)."
      : "A Munkavállaló az eredeti munkakörében nem foglalkoztatható tovább, és a Munkáltató nem tud az állapotának egészségi szempontból megfelelő munkakört felajánlani (Mt. 66. § (7) bekezdés).";
  }
  const clause = protectionClause(input, "(5)");
  return input.otherJob === "declined"
    ? `A Munkáltató a Munkavállalónak a munkaköréhez szükséges képességnek, végzettségnek és gyakorlatnak megfelelő másik, betöltetlen munkakört ajánlott fel, amelyet a Munkavállaló elutasított (Mt. 66. § ${clause}).`
    : `A Munkavállaló munkahelyén nincs a munkaköréhez szükséges képességnek, végzettségnek és gyakorlatnak megfelelő másik, betöltetlen munkakör (Mt. 66. § ${clause}).`;
}

/** The rule for a parent, (6), sends on to the one about the years before retirement. */
function protectionClause({ situation }: EmployerNoticeInput, rule: "(4)" | "(5)") {
  return situation === "parent" ? `(6) és ${rule} bekezdése` : `${rule} bekezdése`;
}

/* ── the parts the two papers share ────────────────────────────────────────────────────────── */

function parties(details: ContractDetails): ContractBlock {
  const detail = detailOf(details);
  const row = (id: string, label: string, ...content: Inline[]) => ({
    id,
    label: [text(label)],
    content,
  });
  return {
    type: "parties",
    id: "parties",
    parties: [
      {
        role: [text("Munkáltató")],
        name: [detail("company.legalName")],
        lines: [
          row("seat", "Székhely", detail("company.seat")),
          row("registration", "Cégjegyzékszám", detail("company.registrationNumber")),
          row("tax", "Adószám", detail("company.taxNumber")),
          row(
            "representative",
            "Képviseli",
            detail("company.representativeName"),
            text(", "),
            detail("company.representativeTitleHu"),
          ),
        ],
      },
      {
        role: [text("Munkavállaló")],
        name: [detail("employee.legalName")],
        lines: [
          row("address", "Lakcím", detail("employee.address")),
          row("taxId", "Adóazonosító jel", detail("employee.taxIdentifier")),
          row("job", "Munkakör", detail("employee.jobTitle")),
        ],
      },
    ],
  };
}

function leaveClause(leaveDays: string) {
  return line(
    "leave",
    text(
      leaveDays
        ? `A Munkáltató a munkaviszony megszűnéséig ki nem adott, időarányosan járó ${leaveDays.replace(".", ",")} munkanap szabadságot pénzben megváltja (Mt. 125. §).`
        : "A Munkáltató a munkaviszony megszűnéséig ki nem adott, időarányosan járó szabadságot pénzben megváltja (Mt. 125. §).",
    ),
  );
}

function handoverClause(details: ContractDetails) {
  const place = details["company.handoverPlace"];
  return line(
    "handover",
    text(
      `A Munkavállaló legkésőbb az utolsó munkában töltött napján átadja a munkakörét, visszaadja a nála lévő munkaeszközöket, iratokat és hozzáféréseket, és elszámol a Munkáltatóval. Az átadás helye: ${place || "a Munkáltató székhelye"}. Az átadás és az elszámolás feltételeit a Munkáltató biztosítja (Mt. 80. § (1) bekezdés).`,
    ),
  );
}

function issued(details: ContractDetails) {
  return paragraph(
    "issued",
    text("Kelt: "),
    detailOf(details)("company.signingPlace"),
    text(", "),
    { type: "value", key: "issuedOn" },
  );
}

function signatures(details: ContractDetails): ContractBlock {
  const detail = detailOf(details);
  return {
    type: "signatures",
    id: "signatures",
    signatures: [
      [
        line("company-name", detail("company.representativeName")),
        line("company-title", detail("company.representativeTitleHu")),
        line("company-company", detail("company.legalName")),
        line("company-role", text("Munkáltató")),
      ],
      [
        line("employee-name", detail("employee.legalName")),
        line("employee-role", text("Munkavállaló")),
      ],
    ],
  };
}

function detailOf(details: ContractDetails) {
  return (field: ContractFieldKey): Inline => {
    const known = details[field];
    if (!known && contractField(field).required) return { type: "gap", field };
    return text(formatContractDetail(field, known ?? "", "hu"));
  };
}

const day = (value: string) => formatDateLabel(value, "hu-HU", { style: "long" });
const line = (id: string, ...content: Inline[]): Line => ({ id, content });
const paragraph = (id: string, ...content: Inline[]): ContractBlock => ({
  type: "paragraph",
  id,
  content,
});
const heading = (id: string, words: string) => paragraph(id, text(words, true));
const title = (words: string): ContractBlock => ({
  type: "title",
  id: "title",
  content: [text(words)],
});
