import type { AppLocale } from "@/src/i18n/locales";
import { formatDateRangeLabel, formatDateTime, formatHoursWithUnit } from "@/src/lib/formatting";
import type { NotificationType } from "@/src/server/db/generated/enums";

export type NotificationMetadata = Record<string, unknown>;

export type NotificationContent = {
  title: string;
  body: string;
  emailSubject: string;
};

export function buildNotificationContent(
  type: NotificationType,
  locale: AppLocale,
  metadata: NotificationMetadata,
): NotificationContent {
  const hu = locale === "hu";
  const month = formatMonth(metadata.periodStart, locale);
  const reason = textValue(metadata.reason);
  const projects = stringList(metadata.projectNames);

  switch (type) {
    case "WEEKLY_HOURS_REMINDER":
      return weeklyReminderContent(locale, metadata, projects);
    case "TIME_REOPENED":
      return timeReopenedContent(locale, metadata);
    case "WEEK_CLOSED_SUMMARY":
      return weekClosedSummaryContent(locale, metadata);
    case "CLOSED_WEEK_MISSING_DIGEST":
      return closedWeekDigestContent(locale, metadata);
    case "INACTIVE_MEMBERS_DIGEST":
      return inactiveMembersDigestContent(locale, metadata);
    case "MONTHLY_INVOICE_REMINDER":
      return hu
        ? {
            title: "Számlafeltöltés szükséges",
            body: `A(z) ${month} havi jóváhagyott timesheethez még nincs feltöltve számla.`,
            emailSubject: `Sheet Happens: számlafeltöltés szükséges (${month})`,
          }
        : {
            title: "Invoice upload required",
            body: `The approved timesheet for ${month} is still waiting for an invoice.`,
            emailSubject: `Sheet Happens: invoice upload required (${month})`,
          };
    case "TIMESHEET_SUBMITTED":
      return hu
        ? {
            title: "Timesheet beküldve",
            body: `${textValue(metadata.memberName) || "Egy kontraktor"} beküldte a(z) ${month} havi timesheetet.`,
            emailSubject: `Sheet Happens: beküldött timesheet (${month})`,
          }
        : {
            title: "Timesheet submitted",
            body: `${textValue(metadata.memberName) || "A contractor"} submitted the timesheet for ${month}.`,
            emailSubject: `Sheet Happens: submitted timesheet (${month})`,
          };
    case "TIMESHEET_APPROVED":
      return workflowContent(
        hu,
        "A timesheeted jóváhagyva",
        `A(z) ${month} havi timesheetet jóváhagyták.`,
        "Your timesheet was approved",
        `Your timesheet for ${month} was approved.`,
      );
    case "TIMESHEET_REJECTED":
      return workflowContent(
        hu,
        "A timesheeted elutasítva",
        reason
          ? `A(z) ${month} havi timesheetet elutasították: ${reason}`
          : `A(z) ${month} havi timesheetet elutasították.`,
        "Your timesheet was rejected",
        reason
          ? `Your timesheet for ${month} was rejected: ${reason}`
          : `Your timesheet for ${month} was rejected.`,
      );
    case "INVOICE_UPLOADED":
      return hu
        ? {
            title: "Új számla ellenőrzésre",
            body: `${textValue(metadata.memberName) || "Egy kontraktor"} számlát töltött fel a(z) ${month} havi timesheethez.`,
            emailSubject: `Sheet Happens: új számla (${month})`,
          }
        : {
            title: "New invoice for review",
            body: `${textValue(metadata.memberName) || "A contractor"} uploaded an invoice for ${month}.`,
            emailSubject: `Sheet Happens: new invoice (${month})`,
          };
    case "INVOICE_REJECTED":
      return workflowContent(
        hu,
        "A számlád elutasítva",
        reason
          ? `A(z) ${month} havi számlát elutasították: ${reason}`
          : `A(z) ${month} havi számlát elutasították.`,
        "Your invoice was rejected",
        reason
          ? `Your invoice for ${month} was rejected: ${reason}`
          : `Your invoice for ${month} was rejected.`,
      );
    case "INVOICE_ACCEPTED":
      return workflowContent(
        hu,
        "A számlád elfogadva",
        `A(z) ${month} havi számlát elfogadták.`,
        "Your invoice was accepted",
        `Your invoice for ${month} was accepted.`,
      );
    case "TIMESHEET_PAID":
      return workflowContent(
        hu,
        "Kifizetés rögzítve",
        `A(z) ${month} havi timesheet kifizetett állapotba került.`,
        "Payment recorded",
        `Your timesheet for ${month} was marked as paid.`,
      );
    case "PAYSLIP_AVAILABLE":
      return workflowContent(
        hu,
        "Új bérjegyzék érhető el",
        `Elérhető a(z) ${month} havi bérjegyzéked.`,
        "New payslip available",
        `Your payslip for ${month} is now available.`,
      );
    case "TIME_ENTRY_ADMIN_MODIFIED":
      // `time_entry.admin_deleted` rides on the same type; its audit payload is the only one with
      // a `deletedAt`, and "changed" would undersell an entry that is gone.
      if (textValue(metadata.deletedAt)) {
        return workflowContent(
          hu,
          "Admin törölte az időbejegyzésedet",
          reason
            ? `Egy admin törölte az egyik időbejegyzésedet. Indok: ${reason}`
            : "Egy admin törölte az egyik időbejegyzésedet.",
          "An admin deleted your time entry",
          reason
            ? `An admin deleted one of your time entries. Reason: ${reason}`
            : "An admin deleted one of your time entries.",
        );
      }

      return workflowContent(
        hu,
        "Admin módosította az időbejegyzésedet",
        reason
          ? `Egy admin módosította az időbejegyzésedet. Indok: ${reason}`
          : "Egy admin módosította az időbejegyzésedet.",
        "An admin changed your time entry",
        reason
          ? `An admin changed your time entry. Reason: ${reason}`
          : "An admin changed your time entry.",
      );
    case "LEAVE_RECORDED_BY_ADMIN": {
      const leave = formatLeave(metadata, locale);
      return workflowContent(
        hu,
        "Egy admin szabadságot rögzített neked",
        leave
          ? `Egy admin rögzítette a távollétedet: ${leave}.`
          : "Egy admin rögzítette a távollétedet.",
        "An admin recorded leave for you",
        leave ? `An admin recorded your time off: ${leave}.` : "An admin recorded your time off.",
      );
    }
    case "LEAVE_CHANGED_BY_ADMIN": {
      const leave = formatLeave(metadata, locale);
      const deleted = metadata.change === "deleted";
      return workflowContent(
        hu,
        deleted ? "Egy admin törölte a szabadságodat" : "Egy admin módosította a szabadságodat",
        deleted
          ? leave
            ? `Egy admin törölte a távollétedet: ${leave}.`
            : "Egy admin törölte a távollétedet."
          : leave
            ? `Egy admin módosította a távollétedet, most így szerepel: ${leave}.`
            : "Egy admin módosította a távollétedet.",
        deleted ? "An admin deleted your leave" : "An admin changed your leave",
        deleted
          ? leave
            ? `An admin deleted your time off: ${leave}.`
            : "An admin deleted your time off."
          : leave
            ? `An admin changed your time off; it now reads: ${leave}.`
            : "An admin changed your time off.",
      );
    }
    case "LEAVE_HOLIDAYS_UNAVAILABLE": {
      const year = textValue(metadata.year) || String(metadata.year ?? "");
      return workflowContent(
        hu,
        `Nem érhető el a ${year}. évi ünnepnaptár`,
        `Egy szabadság rögzítésekor nem tudtuk ellenőrizni a szabadságkeretet, mert a ${year}. évi magyar ünnepnapok nem tölthetők le. A szabadság mentésre került; a napok száma magától helyreáll, amint az ünnepnaptár elérhető.`,
        `The ${year} holiday calendar is unavailable`,
        `A leave was recorded without checking the allowance, because the Hungarian public holidays for ${year} could not be fetched. The leave was saved; its day count corrects itself once the calendar is available.`,
      );
    }
    case "SICK_NOTE_REMINDER":
      return sickNoteReminderContent(locale, metadata);
    case "LEAVE_MONTH_END_REMINDER":
      // Lines rather than one paragraph: the email keeps them, the in-app list reads them as one.
      return hu
        ? {
            title: "Közeleg a hónap vége: nézd át a szabadságaidat",
            body: [
              "Szia! 👋",
              "Közeleg a hónap vége, ezért kérlek, nézd meg, hogy az e havi szabikat, betegszabikat (ha volt) beírtad-e. 🗓️",
              "Ha a hónapban még szabadságon leszel, és nem írtad be, akkor kérlek, holnap 12:00-ig tedd meg. 🙂",
              "Ha egy korábbi nap hiányzik, azt már csak admin tudja rögzíteni, ezért szólj az adminnak.",
              "Ha voltál betegszabadságon, és még nem töltötted fel az orvosi igazolást, töltsd fel, amint megkapod.",
              "✨ Köszönöm! ✨",
            ].join("\n"),
            emailSubject: `Sheet Happens: szabadságok ellenőrzése (${month})`,
          }
        : {
            title: "Month end is coming: check your leave",
            body: [
              "Hi! 👋",
              "The month is nearly over, so please check that this month's vacation and sick leave (if any) are recorded. 🗓️",
              "If you will be on leave later this month and have not recorded it yet, please do so by 12:00 tomorrow. 🙂",
              "If an earlier day is missing, only an admin can record it now, so please let an admin know.",
              "If you were on sick leave and have not uploaded the sick note yet, please upload it as soon as you have it.",
              "✨ Thank you! ✨",
            ].join("\n"),
            emailSubject: `Sheet Happens: check your leave (${month})`,
          };
    default:
      return hu
        ? {
            title: "Sheet Happens értesítés",
            body: "Új értesítésed érkezett.",
            emailSubject: "Sheet Happens értesítés",
          }
        : {
            title: "Sheet Happens notification",
            body: "You have a new notification.",
            emailSubject: "Sheet Happens notification",
          };
  }
}

/** The zone every weekly-lock deadline is stated in, whoever reads it. */
const LOCK_TIMEZONE = "Europe/Budapest";

function weeklyReminderContent(
  locale: AppLocale,
  metadata: NotificationMetadata,
  missingProjectNames: string[],
): NotificationContent {
  const hu = locale === "hu";
  const kind = textValue(metadata.kind);

  // Before the weekly lock's reminder rhythm starts, the old Friday afternoon text still goes out.
  if (kind !== "friday" && kind !== "monday") {
    return hu
      ? {
          title: "Hiányzó heti időbejegyzések",
          body: missingProjectNames.length
            ? `Még nincs rögzített időd erre a hétre: ${missingProjectNames.join(", ")}.`
            : "Még nincs rögzített időd erre a hétre.",
          emailSubject: "Sheet Happens: hiányzó heti időbejegyzések",
        }
      : {
          title: "Missing weekly time entries",
          body: missingProjectNames.length
            ? `You have not logged time this week for: ${missingProjectNames.join(", ")}.`
            : "You have not logged time for this week yet.",
          emailSubject: "Sheet Happens: missing weekly time entries",
        };
  }

  const week = formatWeek(metadata, locale);
  const closesAt = formatDeadline(metadata.closesAt, locale);
  const hours = hoursBlock(metadata, locale);
  const exempt = metadata.lockExempt === true;

  if (kind === "friday") {
    return hu
      ? {
          title: "Rögzítsd a heti óráidat",
          body: [
            `Szia! Kérlek, nézd át és rögzítsd a heti óráidat (${week}).`,
            exempt
              ? `A hét ${closesAt} zárul; adminként utána is módosíthatod az óráidat.`
              : `A hét ${closesAt} zárul, utána már csak admin nyithatja vissza.`,
            hours,
          ].join("\n\n"),
          emailSubject: `Sheet Happens: heti órák rögzítése (${week})`,
        }
      : {
          title: "Log this week's hours",
          body: [
            `Hi! Please review and log your hours for this week (${week}).`,
            exempt
              ? `The week closes ${closesAt}; as an admin you can still change your hours after that.`
              : `The week closes ${closesAt}; after that only an admin can reopen it.`,
            hours,
          ].join("\n\n"),
          emailSubject: `Sheet Happens: log your hours (${week})`,
        };
  }

  return hu
    ? {
        title: "Ma éjfélkor zárul a múlt hét",
        body: [
          `Szia! A múlt hét (${week}) ma éjfélkor (${closesAt}) zárul.`,
          exempt
            ? "Ha még hiányzik valami, kérlek, most rögzítsd; adminként a zárás után is módosíthatsz."
            : "Ha még hiányzik valami, most rögzítsd: utána már csak admin nyithatja vissza.",
          hours,
        ].join("\n\n"),
        emailSubject: `Sheet Happens: ma éjfélkor zárul a múlt hét (${week})`,
      }
    : {
        title: "Last week closes tonight",
        body: [
          `Hi! Last week (${week}) closes tonight at midnight (${closesAt}).`,
          exempt
            ? "If anything is missing, please log it now; as an admin you can still make changes later."
            : "If anything is missing, log it now: after that only an admin can reopen it.",
          hours,
        ].join("\n\n"),
        emailSubject: `Sheet Happens: last week closes tonight (${week})`,
      };
}

function timeReopenedContent(locale: AppLocale, metadata: NotificationMetadata) {
  const hu = locale === "hu";
  const member = textValue(metadata.memberName) || (hu ? "egy tag" : "a member");
  const openedBy = textValue(metadata.openedByName) || (hu ? "Egy admin" : "An admin");
  const range = formatDateRangeLabel(
    textValue(metadata.fromDate),
    textValue(metadata.toDate) || textValue(metadata.fromDate),
    locale,
  );
  const closesAt = formatDeadline(metadata.closesAt, locale);
  const reason = textValue(metadata.reason);
  const byRejection = metadata.source === "TIMESHEET_REJECTION";

  return hu
    ? {
        title: "Időrögzítés visszanyitva",
        body: [
          byRejection
            ? `${openedBy} elutasította ${member} timesheetjét, ezért a hónap újra nyitva: ${range}.`
            : `${openedBy} visszanyitotta ${member} időrögzítését: ${range}.`,
          `Nyitva marad eddig: ${closesAt}. Utána automatikusan újra zárul.`,
          reason ? `Indok: ${reason}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        emailSubject: `Sheet Happens: időrögzítés visszanyitva (${member}, ${range})`,
      }
    : {
        title: "Time logging reopened",
        body: [
          byRejection
            ? `${openedBy} rejected ${member}'s timesheet, so the month is open again: ${range}.`
            : `${openedBy} reopened time logging for ${member}: ${range}.`,
          `It stays open until ${closesAt}, then closes again by itself.`,
          reason ? `Reason: ${reason}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        emailSubject: `Sheet Happens: time logging reopened (${member}, ${range})`,
      };
}

function weekClosedSummaryContent(locale: AppLocale, metadata: NotificationMetadata) {
  const hu = locale === "hu";
  const week = formatWeek(metadata, locale);
  const hours = hoursBlock(metadata, locale);
  const support = textValue(metadata.supportEmail);
  const exempt = metadata.lockExempt === true;

  return hu
    ? {
        title: "Lezárult a heted",
        body: [
          `Szia! A rendszer lezárta a(z) ${week} hetet. Ezeket az órákat rögzítetted:`,
          hours,
          exempt
            ? "Ha valami nem stimmel, adminként a lezárt héten is javíthatod."
            : support
              ? `Ha valami nem stimmel, írj nekünk: ${support} (vagy egyszerűen válaszolj erre az emailre).`
              : "Ha valami nem stimmel, szólj egy adminnak.",
        ].join("\n\n"),
        emailSubject: `Sheet Happens: lezárult a heted (${week})`,
      }
    : {
        title: "Your week is closed",
        body: [
          `Hi! The week of ${week} is now closed. These are the hours you logged:`,
          hours,
          exempt
            ? "If anything looks wrong, you can still fix it: closed weeks stay open to admins."
            : support
              ? `If anything looks wrong, write to us at ${support} (or just reply to this email).`
              : "If anything looks wrong, let an admin know.",
        ].join("\n\n"),
        emailSubject: `Sheet Happens: your week is closed (${week})`,
      };
}

/**
 * Two blocks, each only when it has members: whom to archive, and whom to anonymize. One line per
 * member, `INACTIVE_DIGEST_ROWS` of them at most in a block; the page has the rest.
 */
function inactiveMembersDigestContent(locale: AppLocale, metadata: NotificationMetadata) {
  const hu = locale === "hu";
  const inactive = digestBlock(locale, metadata, inactiveMemberFacts);
  // Digests stored before this block existed do not have it.
  const due = digestBlock(locale, metadata.anonymizable, anonymizableMemberFacts);
  const blocks: string[] = [];

  if (inactive.total > 0 || due.total === 0) {
    blocks.push(
      [
        hu
          ? "Legalább egy éve nem rögzítettek órát, és más nyomuk sincs az alkalmazásban:"
          : "They have logged no hours for at least a year and left no other trace in the app:",
        ...inactive.lines,
        hu
          ? "Archiváld őket, vagy kérd, hogy egy évig ne kérdezzünk róluk."
          : "Archive them, or ask us not to bring them up for a year.",
      ].join("\n"),
    );
  }
  if (due.total > 0) {
    blocks.push(
      [
        hu
          ? "Archivált tagok, akiknél lejárt a megőrzési idő:"
          : "Archived members whose retention period is over:",
        ...due.lines,
        hu
          ? "Nézd át, és ha már nincs szükség a személyes adataikra, anonimizáld őket. Magától senki nem lesz anonimizálva."
          : "Review them, and anonymize those whose personal data is no longer needed. Nobody is anonymized automatically.",
      ].join("\n"),
    );
  }

  const title = inactiveDigestTitle(hu, inactive.total, due.total);
  return { title, body: blocks.join("\n\n"), emailSubject: `Sheet Happens: ${title}` };
}

function inactiveDigestTitle(hu: boolean, inactive: number, due: number) {
  if (due === 0) {
    return hu
      ? `${inactive} inaktív tag vár döntésre`
      : `${inactive} inactive ${inactive === 1 ? "member needs" : "members need"} a decision`;
  }
  if (inactive === 0) {
    return hu
      ? `${due} archivált tag anonimizálható`
      : `${due} archived ${due === 1 ? "member" : "members"} can be anonymized`;
  }
  return hu
    ? `${inactive} inaktív és ${due} archivált tag vár döntésre`
    : `${inactive} inactive and ${due} archived ${due === 1 ? "member" : "members"} need a decision`;
}

function digestBlock(
  locale: AppLocale,
  block: unknown,
  facts: (locale: AppLocale, row: Record<string, unknown>) => string,
) {
  const { total: count, rows } = asRecord(block);
  const lines = (Array.isArray(rows) ? rows : []).flatMap((row) => {
    const value = asRecord(row);
    const name = textValue(value.memberName);
    return name ? [`• ${name}: ${facts(locale, value)}`] : [];
  });
  const total = typeof count === "number" ? count : lines.length;
  const more = total - lines.length;
  if (more > 0) lines.push(locale === "hu" ? `…és még ${more} tag.` : `…and ${more} more.`);
  return { total, lines };
}

function asRecord(value: unknown) {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function anonymizableMemberFacts(locale: AppLocale, row: Record<string, unknown>) {
  const hu = locale === "hu";
  const date = (value: unknown) => formatDateRangeLabel(textValue(value), textValue(value), locale);
  const kept = hu
    ? `megőrzés vége: ${date(row.retentionEndsOn)}`
    : `kept until ${date(row.retentionEndsOn)}`;
  if (!row.lastRecordDate) {
    return hu
      ? `nincs adata, archiválva: ${date(row.archivedOn)}, ${kept}`
      : `no records, archived ${date(row.archivedOn)}, ${kept}`;
  }
  return hu
    ? `utolsó adat: ${date(row.lastRecordDate)}, ${kept}`
    : `last record ${date(row.lastRecordDate)}, ${kept}`;
}

function inactiveMemberFacts(locale: AppLocale, row: Record<string, unknown>) {
  const hu = locale === "hu";
  const date = (value: unknown) => formatDateRangeLabel(textValue(value), textValue(value), locale);
  const months = typeof row.months === "number" ? row.months : 0;
  const ago = hu ? `${months} hónapja` : `${months} ${months === 1 ? "month" : "months"} ago`;
  const project = textValue(row.projectName);
  const facts = row.lastEntryDate
    ? [
        hu
          ? `utolsó óra ${date(row.lastEntryDate)} (${ago})`
          : `last hours ${date(row.lastEntryDate)} (${ago})`,
        ...(project ? [hu ? `projekt: ${project}` : `project: ${project}`] : []),
      ]
    : [
        hu
          ? `soha nem rögzített órát, felvéve: ${date(row.addedOn)} (${ago})`
          : `never logged hours, added ${date(row.addedOn)} (${ago})`,
      ];
  if (row.openSchedule === true) facts.push(hu ? "nyitott munkarend" : "open work schedule");
  if (row.openTimesheets === true) facts.push(hu ? "lezáratlan timesheet" : "unsettled timesheet");
  return facts.join(", ");
}

function closedWeekDigestContent(locale: AppLocale, metadata: NotificationMetadata) {
  const hu = locale === "hu";
  const week = formatWeek(metadata, locale);
  const rows = Array.isArray(metadata.rows) ? metadata.rows : [];
  const lines = rows.flatMap((row) => {
    const value = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
    const name = textValue(value.memberName);
    return name ? [`• ${name}: ${stringList(value.projectNames).join(", ")}`] : [];
  });

  return hu
    ? {
        title: "Hiányzó órák a lezárt héten",
        body: [`Lezárult a(z) ${week} hét. Nem rögzítettek órát:`, ...lines].join("\n"),
        emailSubject: `Sheet Happens: hiányzó órák (${week})`,
      }
    : {
        title: "Missing hours in the closed week",
        body: [`The week of ${week} is closed. No hours were logged by:`, ...lines].join("\n"),
        emailSubject: `Sheet Happens: missing hours (${week})`,
      };
}

function formatWeek(metadata: NotificationMetadata, locale: AppLocale) {
  const start = textValue(metadata.weekStart);
  if (!start) return locale === "hu" ? "ez a hét" : "this week";
  return formatDateRangeLabel(start, textValue(metadata.weekEnd) || start, locale);
}

function formatDeadline(value: unknown, locale: AppLocale) {
  const instant = textValue(value);
  if (!instant || Number.isNaN(new Date(instant).getTime())) {
    return locale === "hu" ? "hétfő éjfélkor" : "at midnight on Monday";
  }
  return formatDateTime(instant, locale === "hu" ? "hu-HU" : "en-GB", {
    timeZone: LOCK_TIMEZONE,
    timeZoneName: "short",
  });
}

/** `• Project: 12 h` lines and a total, from `metadata.projects` / `metadata.totalMinutes`. */
function hoursBlock(metadata: NotificationMetadata, locale: AppLocale) {
  const hu = locale === "hu";
  const projects = Array.isArray(metadata.projects) ? metadata.projects : [];
  const lines = projects.flatMap((project) => {
    const value =
      project && typeof project === "object" ? (project as Record<string, unknown>) : {};
    const name = textValue(value.name);
    const minutes = typeof value.minutes === "number" ? value.minutes : 0;
    return name ? [`• ${name}: ${formatHoursWithUnit(minutes, locale)}`] : [];
  });
  const total = typeof metadata.totalMinutes === "number" ? metadata.totalMinutes : 0;
  return [...lines, `${hu ? "Összesen" : "Total"}: ${formatHoursWithUnit(total, locale)}`].join(
    "\n",
  );
}

function workflowContent(
  hu: boolean,
  huTitle: string,
  huBody: string,
  enTitle: string,
  enBody: string,
): NotificationContent {
  const title = hu ? huTitle : enTitle;
  return { title, body: hu ? huBody : enBody, emailSubject: `Sheet Happens: ${title}` };
}

function formatMonth(value: unknown, locale: AppLocale) {
  if (typeof value !== "string") return locale === "hu" ? "kiválasztott" : "selected";
  const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === "hu" ? "hu-HU" : "en-US", {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(date);
}

/** `vacation, Oct 12 – 14, 2026` or `betegszabadság, 2026. okt. 12. (délelőtt)`. */
function formatLeave(metadata: NotificationMetadata, locale: AppLocale) {
  const startDate = textValue(metadata.startDate);
  const endDate = textValue(metadata.endDate) || startDate;
  if (!startDate) return "";
  const hu = locale === "hu";
  const kind =
    metadata.type === "SICK"
      ? hu
        ? "betegszabadság"
        : "sick leave"
      : hu
        ? "szabadság"
        : "vacation";
  const dayPart =
    metadata.dayPart === "MORNING"
      ? hu
        ? " (délelőtt)"
        : " (morning)"
      : metadata.dayPart === "AFTERNOON"
        ? hu
          ? " (délután)"
          : " (afternoon)"
        : "";
  return `${kind}, ${formatDateRangeLabel(startDate, endDate, locale)}${dayPart}`;
}

function textValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function stringList(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * The sick note reminders (`sick-note-reminders.ts`): one voice from the get-well wish on the
 * first day to the last call on the final workday up to the deadline, the 6th of the month after
 * the leave. Every stage asks the employee to tell us at once if the note will not be in by then.
 * Only ever sent to the employee whose leave it is, so naming the sick leave is fine here, unlike
 * anywhere outside the app.
 */
function sickNoteReminderContent(
  locale: AppLocale,
  metadata: NotificationMetadata,
): NotificationContent {
  const hu = locale === "hu";
  const startDate = textValue(metadata.startDate);
  const endDate = textValue(metadata.endDate);
  const range = startDate && endDate ? formatDateRangeLabel(startDate, endDate, locale) : "";
  const deadline = textValue(metadata.deadline);
  // "a határidőig (2027. jan. 6.)": Hungarian puts the suffix on a word, not after a date's dot.
  const deadlineLabel = deadline ? ` (${formatDateRangeLabel(deadline, deadline, locale)})` : "";
  const byDeadline = hu ? `a határidőig${deadlineLabel}` : `the deadline${deadlineLabel}`;
  const tellUs = hu
    ? `Ha a határidőig${deadlineLabel} nem kapod meg az orvosi igazolást, kérlek, azonnal jelezd nekünk: szólj az adminnak.`
    : `If you will not have the sick note by the deadline${deadlineLabel}, please tell us straight away: let an admin know.`;
  const where = hu
    ? "A Sheet Happensben a Szabadság oldalon, a betegszabadságodat megnyitva tudod feltölteni (PDF, JPG vagy PNG)."
    : "Open your sick leave on the Leave page in Sheet Happens to upload it (PDF, JPG or PNG).";

  switch (textValue(metadata.stage)) {
    case "started":
      return hu
        ? {
            title: "Jobbulást! Várjuk majd az orvosi igazolást",
            body: [
              "Szia! 🍵",
              `Látjuk, hogy betegszabadságon vagy (${range}). Pihenj, és mielőbbi jobbulást kívánunk!`,
              "Az orvos a betegség végén adja ki az igazolást. Amikor megkapod, kérlek, töltsd fel.",
              where,
              tellUs,
              "Addig időnként emlékeztetni fogunk. 🙂",
            ].join("\n"),
            emailSubject: "Sheet Happens: jobbulást, és várjuk az orvosi igazolást",
          }
        : {
            title: "Get well soon! We will need the sick note",
            body: [
              "Hi! 🍵",
              `We see you are on sick leave (${range}). Rest up, and get well soon!`,
              "The doctor issues the sick note when the illness is over. Once you have it, please upload it.",
              where,
              tellUs,
              "We will remind you now and then until it is in. 🙂",
            ].join("\n"),
            emailSubject: "Sheet Happens: get well soon, and we will need the sick note",
          };
    case "lastDay":
      return hu
        ? {
            title: "Ma van a betegszabadságod utolsó napja",
            body: [
              "Szia!",
              `Ma van a betegszabadságod utolsó napja (${range}). Reméljük, már jobban vagy! 💪`,
              "Ha megkaptad az orvosi igazolást, kérlek, töltsd fel.",
              where,
              tellUs,
            ].join("\n"),
            emailSubject: "Sheet Happens: töltsd fel az orvosi igazolást",
          }
        : {
            title: "Today is the last day of your sick leave",
            body: [
              "Hi!",
              `Today is the last day of your sick leave (${range}). We hope you are feeling better! 💪`,
              "Once you have the sick note, please upload it.",
              where,
              tellUs,
            ].join("\n"),
            emailSubject: "Sheet Happens: upload your sick note",
          };
    case "returned":
      return hu
        ? {
            title: "Jó, hogy újra itt vagy! Hiányzik még az orvosi igazolás",
            body: [
              "Szia, jó, hogy újra itt vagy! 👋",
              `A betegszabadságodhoz (${range}) még nem töltötted fel az orvosi igazolást.`,
              `Kérlek, tedd meg ${byDeadline}, mert a könyvelőnek szüksége van rá a bérszámfejtéshez.`,
              where,
              tellUs,
            ].join("\n"),
            emailSubject: "Sheet Happens: hiányzik az orvosi igazolás",
          }
        : {
            title: "Welcome back! The sick note is still missing",
            body: [
              "Hi, welcome back! 👋",
              `The sick note for your sick leave (${range}) has not been uploaded yet.`,
              `Please upload it by ${byDeadline}: the accountant needs it for payroll.`,
              where,
              tellUs,
            ].join("\n"),
            emailSubject: "Sheet Happens: the sick note is missing",
          };
    case "final":
      return hu
        ? {
            title: "Ma az utolsó nap: töltsd fel az orvosi igazolást",
            body: [
              "Szia!",
              `Ma van az utolsó munkanap, amikor még fel tudod tölteni${deadline ? ` (határidő: ${formatDateRangeLabel(deadline, deadline, locale)})` : ""}, és a betegszabadságodhoz (${range}) még mindig hiányzik az orvosi igazolás.`,
              "Kérlek, még ma töltsd fel, mert a könyvelő ez alapján számfejti a béredet. Ha még nem kaptad meg az igazolást, azonnal jelezd nekünk: szólj az adminnak. 🙏",
              where,
            ].join("\n"),
            emailSubject: "Sheet Happens: ma töltsd fel az orvosi igazolást",
          }
        : {
            title: "Last day: upload your sick note",
            body: [
              "Hi!",
              `Today is the last workday to upload it${deadline ? ` (deadline: ${formatDateRangeLabel(deadline, deadline, locale)})` : ""}, and the sick note for your sick leave (${range}) is still missing.`,
              "Please upload it today: the accountant runs your payroll from it. If you do not have the note yet, tell us straight away: let an admin know. 🙏",
              where,
            ].join("\n"),
            emailSubject: "Sheet Happens: upload your sick note today",
          };
    default:
      return hu
        ? {
            title: "Emlékeztető: hiányzik az orvosi igazolás",
            body: [
              "Szia!",
              `A betegszabadságodhoz (${range}) még nem töltötted fel az orvosi igazolást. Kérlek, tedd meg ${byDeadline}.`,
              where,
              tellUs,
            ].join("\n"),
            emailSubject: "Sheet Happens: emlékeztető az orvosi igazolásról",
          }
        : {
            title: "Reminder: the sick note is missing",
            body: [
              "Hi!",
              `The sick note for your sick leave (${range}) has not been uploaded yet. Please upload it by ${byDeadline}.`,
              where,
              tellUs,
            ].join("\n"),
            emailSubject: "Sheet Happens: sick note reminder",
          };
  }
}
