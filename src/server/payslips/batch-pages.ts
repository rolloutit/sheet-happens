import type { PayslipBatchItem, PayslipBatchReason } from "@/src/lib/payslip-batch";

import {
  buildFragments,
  normalizePersonName,
  normalizeText,
  payslipNameMatchesMember,
  readName,
  readPeriod,
} from "./leave-statement";
import type { PdfTextItem } from "./pdf-text";

/**
 * Whose page is whose, in the accountant's PDF of everybody's payslips. No model and no guess: the
 * program that prints them (RLB) puts the month, the name and the ten-digit tax identifier on every
 * page, always the same way. What does not add up is left to the admin, with the reason.
 *
 * Pure. The tax identifier is compared here and never leaves the server or gets stored.
 */

export type PrintedPayslip = {
  page: number;
  hasText: boolean;
  name: string | null;
  taxIdentifier: string | null;
  /** `YYYY-MM`. */
  month: string | null;
  employerTaxNumber: string | null;
  hasWage: boolean;
};

export type BatchMember = {
  id: string;
  displayName: string;
  firstName: string;
  lastName: string;
  kind: "employee" | "inactive" | "contractor" | "archived";
  /** From the last payslip uploaded for them, when it carries their own name. */
  taxIdentifier: string | null;
};

const TITLES = new Set(["dr", "ifj", "id", "ozv", "prof"]);

export function readPrintedPayslip(page: number, items: readonly PdfTextItem[]): PrintedPayslip {
  const fragments = buildFragments(items);
  const period = readPeriod(fragments);
  const name = readName(fragments);
  const identifiers = new Set(
    fragments.flatMap(({ text }) => /^.+?\s*\((\d{10})\)$/u.exec(text)?.[1] ?? []),
  );
  const employer = fragments
    .map(({ text }) => /\((\d{8})-\d-\d{2}\)$/u.exec(text)?.[1])
    .find(Boolean);
  return {
    page,
    hasText: fragments.length > 0,
    name,
    taxIdentifier: name && identifiers.size === 1 ? [...identifiers][0]! : null,
    month: period ? `${period.year}-${String(period.month).padStart(2, "0")}` : null,
    employerTaxNumber: employer ?? null,
    hasWage: fragments.some(({ text }) => /^munkabér(?: [\d ]+)?$/u.test(normalizeText(text))),
  };
}

/**
 * One of the two names has everything the other one has: "Minta Anna Mária" and "Anna Minta". The
 * accountant prints every given name, the app often holds only the one in use.
 */
export function namesOverlap(
  printed: string,
  member: Pick<BatchMember, "displayName" | "firstName" | "lastName">,
) {
  const words = (value: string) =>
    new Set(
      normalizePersonName(value)
        .split(" ")
        .filter((word) => word && !TITLES.has(word)),
    );
  const onPage = words(printed);
  return [member.displayName, `${member.firstName} ${member.lastName}`].some((candidate) => {
    const known = words(candidate);
    const [small, large] = known.size < onPage.size ? [known, onPage] : [onPage, known];
    return small.size >= 2 && [...small].every((word) => large.has(word));
  });
}

type Match = { member: BatchMember | null; reasons: PayslipBatchReason[]; certain: boolean };

const nobody = (reason: PayslipBatchReason): Match => ({
  member: null,
  reasons: [reason],
  certain: false,
});

function matchMember(payslip: PrintedPayslip, members: readonly BatchMember[]): Match {
  const { name, taxIdentifier } = payslip;
  if (!name) return nobody(payslip.hasText ? "name_missing" : "unreadable");

  const byIdentifier = members.filter(
    (member) => taxIdentifier !== null && member.taxIdentifier === taxIdentifier,
  );
  if (byIdentifier.length === 1) {
    const [member] = byIdentifier as [BatchMember];
    // The number is one person's for life, a name can change.
    return namesOverlap(name, member) || payslipNameMatchesMember(name, member)
      ? { member, reasons: [], certain: true }
      : { member, reasons: ["name_changed"], certain: true };
  }

  const exact = members.filter((member) => payslipNameMatchesMember(name, member));
  const possible = exact.filter((member) => !member.taxIdentifier || !taxIdentifier);
  if (possible.length > 1) return nobody("several_people");
  if (possible.length === 1) return { member: possible[0]!, reasons: [], certain: true };
  if (exact.length > 1) return nobody("several_people");
  if (exact.length === 1) {
    return { member: exact[0]!, reasons: ["tax_id_differs"], certain: false };
  }

  // Someone with a known, different number is a different person, so only the others can be meant.
  const partial = members.filter(
    (member) =>
      (member.kind === "employee" || member.kind === "inactive") &&
      (!member.taxIdentifier || !taxIdentifier) &&
      namesOverlap(name, member),
  );
  if (partial.length > 1) return nobody("several_people");
  if (partial.length === 1) {
    return { member: partial[0]!, reasons: ["partial_name"], certain: false };
  }
  return nobody("no_match");
}

/** "Minta Anna Mária" is family name first; a title is not part of either. */
export function splitHungarianName(printed: string) {
  const words = printed
    .trim()
    .split(/\s+/)
    .filter((word) => !TITLES.has(normalizePersonName(word)));
  return { lastName: words[0] ?? "", firstName: words.slice(1).join(" ") };
}

export function mainMonth(pages: readonly Pick<PrintedPayslip, "month">[]): string | null {
  const counts = new Map<string, number>();
  for (const { month } of pages) if (month) counts.set(month, (counts.get(month) ?? 0) + 1);
  return (
    [...counts].sort(
      ([leftMonth, left], [rightMonth, right]) =>
        right - left || rightMonth.localeCompare(leftMonth),
    )[0]?.[0] ?? null
  );
}

export function sortPayslipPages(
  payslips: readonly PrintedPayslip[],
  context: {
    members: readonly BatchMember[];
    uploaded: ReadonlyArray<{ memberId: string; month: string }>;
    /** `YYYY-MM`, today. */
    currentMonth: string;
    /** The first eight digits; null when the company's own number is not filled in. */
    companyTaxNumber: string | null;
  },
): PayslipBatchItem[] {
  const month = mainMonth(payslips);

  // Two pages of one person and month are one payslip: the app keeps one file for a month.
  const groups = new Map<string, PrintedPayslip[]>();
  for (const payslip of payslips) {
    const who = payslip.taxIdentifier ?? (payslip.name && normalizePersonName(payslip.name));
    const key = who && payslip.month ? `${who}|${payslip.month}` : `page ${payslip.page}`;
    groups.set(key, [...(groups.get(key) ?? []), payslip]);
  }

  const rows = [...groups.values()].map((pages) => ({
    pages,
    payslip: pages[0]!,
    match: matchMember(pages[0]!, context.members),
  }));

  const claims = (row: (typeof rows)[number], certainOnly: boolean) =>
    rows.filter(
      (other) =>
        other !== row &&
        other.match.member !== null &&
        other.match.member === row.match.member &&
        other.payslip.month === row.payslip.month &&
        (!certainOnly || other.match.certain),
    ).length > 0;
  // A name that only partly fits gives way to the page that fits the same person fully.
  const settled = rows.map((row) =>
    row.match.member && !row.match.certain && claims(row, true)
      ? { ...row, match: nobody("no_match"), twice: false }
      : { ...row, twice: claims(row, row.match.certain) },
  );

  return settled.map(({ pages, payslip, match, twice }) => {
    const reasons = [...match.reasons];
    let { member } = match;
    // An upload needs an employee profile, so these two are put right on the people page first.
    if (member?.kind === "contractor" || member?.kind === "archived") {
      reasons.splice(0, reasons.length, member.kind);
      member = null;
    }
    if (reasons.includes("no_match") && !payslip.hasWage) reasons.push("no_wage");
    if (twice && member) reasons.push("same_person_twice");
    if (member?.kind === "inactive") reasons.push("inactive");

    if (!payslip.month) reasons.push("month_missing");
    else if (payslip.month > context.currentMonth) reasons.push("future_month");
    else if (payslip.month !== month) reasons.push("other_month");
    if (
      member &&
      context.uploaded.some(
        (existing) => existing.memberId === member.id && existing.month === payslip.month,
      )
    ) {
      reasons.push("already_uploaded");
    }
    if (pages.length > 1) reasons.push("several_pages");
    if (
      context.companyTaxNumber &&
      payslip.employerTaxNumber &&
      payslip.employerTaxNumber !== context.companyTaxNumber
    ) {
      reasons.push("other_employer");
    }

    return {
      pages: pages.map(({ page }) => page),
      printedName: payslip.name,
      month: payslip.month,
      memberId: member?.id ?? null,
      reasons,
      selected: member !== null && !reasons.some((reason) => NEEDS_A_TICK.has(reason)),
      newEmployee:
        reasons.includes("no_match") && payslip.name
          ? {
              ...splitHungarianName(payslip.name),
              startDate: `${payslip.month ?? month ?? context.currentMonth}-01`,
            }
          : null,
    };
  });
}

/**
 * A payslip in the wrong hands cannot be taken back, so these wait for the admin's own tick. The
 * rest of the reasons are only worth knowing.
 */
const NEEDS_A_TICK: ReadonlySet<PayslipBatchReason> = new Set([
  "partial_name",
  "tax_id_differs",
  "same_person_twice",
  "month_missing",
  "future_month",
  "already_uploaded",
  "other_employer",
]);
