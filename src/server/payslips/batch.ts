import type {
  PayslipBatchDecision,
  PayslipBatchNewEmployee,
  PayslipBatchReview,
} from "@/src/lib/payslip-batch";
import { prisma } from "@/src/server/db/client";
import type { PayslipReconcileOutcome } from "@/src/server/leave/payslip-balance";
import { getObjectStorage, type ObjectStorage } from "@/src/server/storage";
import { formatDateOnly, parseDateOnly } from "@/src/server/time-tracking";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking/dates";
import {
  InvitationConflictError,
  inviteMember,
  normalizeInvitationEmail,
} from "@/src/server/users/invitations";

import {
  mainMonth,
  namesOverlap,
  readPrintedPayslip,
  sortPayslipPages,
  type BatchMember,
  type PrintedPayslip,
} from "./batch-pages";
import {
  PayslipError,
  uploadPayslip,
  validatePayslipFile,
  type PayslipFileInput,
  type PayslipRequestMetadata,
} from "./payslips";
import { extractPdfTextItems, openPdfPages } from "./pdf-text";

/** Far above any month's payslips, and low enough that a wrong PDF is refused quickly. */
export const PAYSLIP_BATCH_MAX_PAGES = 200;
/** Where a new employee's account starts; the same as the invitation form's defaults. */
const NEW_EMPLOYEE_TIMEZONE = "Europe/Budapest";

export type PayslipBatchErrorCode = "unreadable" | "too_many_pages" | "invalid_pages";

export class PayslipBatchError extends Error {
  constructor(readonly code: PayslipBatchErrorCode) {
    super(code);
    this.name = "PayslipBatchError";
  }
}

type PayslipBatchDeps = {
  storage?: ObjectStorage;
  now?: Date;
  invite?: typeof inviteMember;
};

export type PayslipBatchFailure =
  | "already_uploaded"
  | "month_differs"
  | "same_person_twice"
  | "email_taken"
  | "invitation_pending"
  | "invitation_failed"
  | "employee_required"
  | "failed";

export type PayslipBatchResult = {
  pages: number[];
  name: string | null;
  month: string;
} & (
  | {
      status: "uploaded" | "replaced";
      leaveReconciliation: PayslipReconcileOutcome;
      /** For a new employee: whether the invitation email went out. */
      invitation: "sent" | "not_sent" | null;
    }
  | { status: "failed"; reason: PayslipBatchFailure }
);

type PdfPages = Awaited<ReturnType<typeof openPdfPages>>;

async function withPages<T>(file: PayslipFileInput, work: (pdf: PdfPages) => Promise<T>) {
  validatePayslipFile(file);
  let pdf: PdfPages;
  try {
    pdf = await openPdfPages(file.bytes);
  } catch {
    throw new PayslipBatchError("unreadable");
  }
  try {
    if (pdf.pageCount > PAYSLIP_BATCH_MAX_PAGES) throw new PayslipBatchError("too_many_pages");
    return await work(pdf);
  } finally {
    await pdf.close();
  }
}

/** Reads the PDF and says whose each page is. Writes nothing. */
export async function reviewPayslipBatch(
  file: PayslipFileInput,
  deps: PayslipBatchDeps = {},
): Promise<PayslipBatchReview> {
  const payslips = await withPages(file, async (pdf) => {
    const pages: PrintedPayslip[] = [];
    for (let page = 1; page <= pdf.pageCount; page += 1) {
      pages.push(readPrintedPayslip(page, await pdf.readPage(page)));
    }
    return pages;
  });

  const months = [...new Set(payslips.flatMap(({ month }) => month ?? []))];
  const [members, existing, company] = await Promise.all([
    loadBatchMembers(deps.storage),
    prisma.payslip.findMany({
      where: {
        // The admin can choose any month for a page that has none, so then all of them count.
        ...(payslips.every(({ month }) => month) && {
          periodStart: { in: months.map(monthStart) },
        }),
        document: { status: "AVAILABLE", deletedAt: null },
      },
      select: { employeeMemberId: true, periodStart: true },
    }),
    prisma.companyProfile.findUnique({ where: { id: "system" }, select: { taxNumber: true } }),
  ]);
  const uploaded = existing.map((payslip) => ({
    memberId: payslip.employeeMemberId,
    month: formatDateOnly(payslip.periodStart).slice(0, 7),
  }));

  return {
    items: sortPayslipPages(payslips, {
      members: members.map(({ member }) => member),
      uploaded,
      currentMonth: getTodayIsoInTimezone(NEW_EMPLOYEE_TIMEZONE, deps.now).slice(0, 7),
      companyTaxNumber: /^\d{8}/.exec(company?.taxNumber?.replace(/\s/g, "") ?? "")?.[0] ?? null,
    }),
    month: mainMonth(payslips),
    employees: members
      .filter(({ member }) => member.kind === "employee" || member.kind === "inactive")
      .map(({ member, email, status }) => ({
        id: member.id,
        name: member.displayName,
        email,
        active: status === "ACTIVE",
      })),
    uploaded,
  };
}

/** A PDF of only these pages, for the admin to look at before anything is saved. */
export async function cutPayslipBatchPages(file: PayslipFileInput, pages: readonly number[]) {
  return withPages(file, (pdf) => {
    assertPages(pages, pdf.pageCount);
    return pdf.cut(pages);
  });
}

/**
 * Saves what the admin confirmed, one person after the other. A payslip that cannot be saved is
 * reported and the rest goes on, so the same file can be brought in again for the missing ones.
 */
export async function importPayslipBatch(
  input: {
    file: PayslipFileInput;
    decisions: readonly PayslipBatchDecision[];
    actorMemberId: string;
    requestMetadata?: PayslipRequestMetadata;
  },
  deps: PayslipBatchDeps = {},
): Promise<PayslipBatchResult[]> {
  return withPages(input.file, async (pdf) => {
    const allPages = input.decisions.flatMap(({ pages }) => pages);
    assertPages(allPages, pdf.pageCount);

    const results: PayslipBatchResult[] = [];
    const done = new Set<string>();
    for (const decision of input.decisions) {
      const { pages, month } = decision;
      const printed = readPrintedPayslip(pages[0]!, await pdf.readPage(pages[0]!));
      const base = { pages: [...pages], name: printed.name, month };
      try {
        results.push({ ...base, ...(await importOne(pdf, decision, printed, input, done, deps)) });
      } catch (error) {
        if (!(error instanceof BatchRowError)) {
          console.error("[payslips] one payslip of a batch failed", error);
        }
        results.push({
          ...base,
          status: "failed",
          reason: error instanceof BatchRowError ? error.reason : "failed",
        });
      }
    }
    return results;
  });
}

class BatchRowError extends Error {
  constructor(readonly reason: PayslipBatchFailure) {
    super(reason);
  }
}

async function importOne(
  pdf: PdfPages,
  decision: PayslipBatchDecision,
  printed: PrintedPayslip,
  input: Parameters<typeof importPayslipBatch>[0],
  done: Set<string>,
  deps: PayslipBatchDeps,
) {
  const { pages, month } = decision;
  if (printed.month && printed.month !== month) throw new BatchRowError("month_differs");

  // Cut and checked first, so a page that cannot be cut never leaves a new employee behind.
  const bytes = await pdf.cut(pages);
  const own = readPrintedPayslip(pages[0]!, await extractPdfTextItems(bytes));
  if (own.name !== printed.name || own.taxIdentifier !== printed.taxIdentifier) {
    throw new Error("The cut PDF does not start with the page it was cut from.");
  }

  let memberId: string;
  let invitation: "sent" | "not_sent" | null = null;
  if ("newEmployee" in decision) {
    ({ memberId, invitation } = await addEmployee(decision.newEmployee, input.actorMemberId, deps));
  } else {
    memberId = decision.memberId;
  }

  const key = `${memberId}|${month}`;
  if (done.has(key)) throw new BatchRowError("same_person_twice");
  const periodStart = monthStart(month);
  if (!decision.replace) {
    const taken = await prisma.payslip.findUnique({
      where: { employeeMemberId_periodStart: { employeeMemberId: memberId, periodStart } },
      select: { id: true },
    });
    if (taken) throw new BatchRowError("already_uploaded");
  }

  const employee = await prisma.member.findUnique({
    where: { id: memberId },
    select: { displayName: true },
  });
  try {
    const result = await uploadPayslip(
      {
        employeeMemberId: memberId,
        actorMemberId: input.actorMemberId,
        periodStart,
        // Every decision is a row the admin left ticked in the review.
        personConfirmed: true,
        file: {
          bytes: Buffer.from(bytes),
          originalFilename: `${printed.name ?? employee?.displayName ?? "Bérjegyzék"} - bérjegyzék ${month}.pdf`,
          contentType: "application/pdf",
          byteSize: bytes.byteLength,
        },
        requestMetadata: input.requestMetadata,
      },
      { storage: deps.storage, now: deps.now },
    );
    done.add(key);
    return {
      name: employee?.displayName ?? printed.name,
      status: result.replaced ? ("replaced" as const) : ("uploaded" as const),
      leaveReconciliation: result.leaveReconciliation,
      invitation,
    };
  } catch (error) {
    if (error instanceof PayslipError && error.message === "Employee profile required.") {
      throw new BatchRowError("employee_required");
    }
    throw error;
  }
}

async function addEmployee(
  employee: PayslipBatchNewEmployee,
  actorMemberId: string,
  deps: PayslipBatchDeps,
): Promise<{ memberId: string; invitation: "sent" | "not_sent" }> {
  try {
    const { memberId } = await (deps.invite ?? inviteMember)({
      email: employee.email,
      firstName: employee.firstName,
      lastName: employee.lastName,
      profile: "EMPLOYEE",
      timezone: NEW_EMPLOYEE_TIMEZONE,
      validFrom: parseDateOnly(employee.startDate, "Choose a valid first working day."),
      employment: { preset: employee.preset, startDate: employee.startDate },
      invitedByMemberId: actorMemberId,
    });
    return { memberId, invitation: "sent" };
  } catch (error) {
    if (error instanceof InvitationConflictError) {
      if (error.code === "EXISTING_MEMBER") throw new BatchRowError("email_taken");
      if (error.code === "PENDING_INVITATION") throw new BatchRowError("invitation_pending");
      throw new BatchRowError("invitation_failed");
    }
    // The email goes out after the member is saved. When only that failed, the member is there, the
    // payslip can be theirs, and the invitation can be sent again on the people page.
    const member = await prisma.member.findFirst({
      where: {
        email: normalizeInvitationEmail(employee.email),
        currentProfile: "EMPLOYEE",
        status: "INVITED",
        deletedAt: null,
      },
      select: { id: true },
    });
    console.error("[payslips] inviting a new employee failed", error);
    if (!member) throw new BatchRowError("invitation_failed");
    return { memberId: member.id, invitation: "not_sent" };
  }
}

/** Everybody a page could be of, with the tax identifier their own last payslip carries. */
async function loadBatchMembers(storage?: ObjectStorage) {
  const members = await prisma.member.findMany({
    where: { anonymizedAt: null },
    orderBy: [{ displayName: "asc" }, { email: "asc" }],
    select: {
      id: true,
      displayName: true,
      firstName: true,
      lastName: true,
      email: true,
      status: true,
      currentProfile: true,
      deletedAt: true,
      payslips: {
        where: { document: { status: "AVAILABLE", deletedAt: null } },
        orderBy: { periodStart: "desc" },
        take: 1,
        select: { document: { select: { storageBucket: true, storageKey: true } } },
      },
    },
  });

  return Promise.all(
    members.map(async ({ payslips, email, status, currentProfile, deletedAt, ...person }) => {
      const kind: BatchMember["kind"] =
        deletedAt || status === "DELETED"
          ? "archived"
          : currentProfile !== "EMPLOYEE"
            ? "contractor"
            : status === "INACTIVE"
              ? "inactive"
              : "employee";
      const document = payslips[0]?.document;
      const taxIdentifier = document
        ? await readStoredTaxIdentifier(document, person, storage)
        : null;
      return { member: { ...person, kind, taxIdentifier } satisfies BatchMember, email, status };
    }),
  );
}

async function readStoredTaxIdentifier(
  document: { storageBucket: string; storageKey: string },
  person: Pick<BatchMember, "displayName" | "firstName" | "lastName">,
  storage?: ObjectStorage,
) {
  try {
    const stored = await (storage ?? getObjectStorage()).getObject({
      bucket: document.storageBucket,
      key: document.storageKey,
    });
    const items = await extractPdfTextItems(new Uint8Array(stored.body));
    const { name, taxIdentifier } = readPrintedPayslip(1, items);
    // A file that was once uploaded to the wrong person must not teach the app a wrong number.
    return name && namesOverlap(name, person) ? taxIdentifier : null;
  } catch {
    // Then the name alone decides, as it does for somebody's first payslip.
    return null;
  }
}

function assertPages(pages: readonly number[], pageCount: number) {
  const valid =
    pages.length > 0 &&
    new Set(pages).size === pages.length &&
    pages.every((page) => Number.isInteger(page) && page >= 1 && page <= pageCount);
  if (!valid) throw new PayslipBatchError("invalid_pages");
}

function monthStart(month: string) {
  return parseDateOnly(`${month}-01`, "Choose a valid month.");
}
