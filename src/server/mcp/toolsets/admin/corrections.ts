import { z } from "zod";

import { saveAdminReportLineEdits } from "@/src/server/reports";
import {
  getMemberTimeEntry,
  parseDateOnly,
  saveMonthlyHourDeclaration,
} from "@/src/server/time-tracking";

import type { McpActor } from "../../actor";
import { MCP_LIMITS } from "../../config";
import { fail, failWithCode, ok } from "../../results";
import { billable, description, durationMinutes, entryId, entryView } from "../../schemas/common";
import { durationText, entryLine, toEntryView } from "../time/shared";
import { adminWriteTool, memberId, month, reason } from "./shared";

/**
 * The entry a correction names, or the refusal.
 *
 * The declared check is not optional. A declared month is two records that must agree, and
 * `saveAdminReportLineEdits` relies on the report never showing such a line — an agent can name any
 * id, so the guard has to be here.
 */
async function readCorrectable(args: { memberId: string; entryId: string }) {
  const row = await getMemberTimeEntry({ memberId: args.memberId, timeEntryId: args.entryId });

  if (!row) {
    return {
      refusal: fail("ENTRY_NOT_FOUND", "That member has no entry with that id.", {
        entryId: args.entryId,
      }),
    };
  }

  if (row.source === "DECLARED") return { refusal: failWithCode("ENTRY_IS_DECLARED") };

  return { row };
}

function provenance(actor: McpActor) {
  return { actorMemberId: actor.member.id, requestMetadata: actor.requestMetadata };
}

export const correctEntryTool = adminWriteTool({
  name: "admin_correct_entry",
  title: "Correct someone's entry",
  description: `Correct the length, the description or the billable flag of one member's time entry. The member is notified with \`reason\` and sees on the entry who changed it.

Give at least one of \`durationMinutes\`, \`description\` and \`billable\`. Changing the length drops the entry's start and end time. The day and the project cannot be changed here. Weeks already closed for members can still be corrected; a month with a submitted timesheet cannot (\`ENTRY_LOCKED\`): reject the timesheet first. The one exception is a correction of \`billable\` alone, which no timesheet amount depends on. Declared hours go through \`admin_correct_declared_hours\`.

Returns the entry before and after.`,
  inputSchema: z
    .object({
      memberId,
      entryId,
      durationMinutes: durationMinutes.optional(),
      description: description.optional(),
      billable: billable.optional(),
      reason,
    })
    .strict()
    .refine(
      (args) =>
        args.durationMinutes !== undefined ||
        args.description !== undefined ||
        args.billable !== undefined,
      { message: "Give at least one of durationMinutes, description and billable." },
    ),
  outputSchema: z.object({ before: entryView, after: entryView }).strict(),
  async run(args, actor) {
    const { row, refusal } = await readCorrectable(args);
    if (refusal) return refusal;

    await saveAdminReportLineEdits({
      edits: [
        {
          id: args.entryId,
          ...(args.durationMinutes === undefined ? {} : { durationMinutes: args.durationMinutes }),
          ...(args.description === undefined ? {} : { description: args.description }),
          ...(args.billable === undefined ? {} : { billable: args.billable }),
        },
      ],
      reason: args.reason,
      ...provenance(actor),
    });

    const updated = await getMemberTimeEntry({
      memberId: args.memberId,
      timeEntryId: args.entryId,
    });

    if (!updated) {
      return fail("ENTRY_NOT_FOUND", "The entry was corrected but is no longer readable.");
    }

    const structured = { before: toEntryView(row, actor), after: toEntryView(updated, actor) };

    return ok(structured, [
      `Before: ${entryLine(structured.before)}`,
      `After: ${entryLine(structured.after)}`,
    ]);
  },
});

export const deleteEntryTool = adminWriteTool({
  name: "admin_delete_entry",
  title: "Delete someone's entry",
  description: `Delete one member's time entry. The member is notified with \`reason\`.

There is no admin undo here, so read the entry back to the admin first. A month with a submitted timesheet refuses with \`ENTRY_LOCKED\`, and declared hours cannot be deleted (\`ENTRY_IS_DECLARED\`).`,
  inputSchema: z.object({ memberId, entryId, reason }).strict(),
  outputSchema: z.object({ deleted: entryView }).strict(),
  async run(args, actor) {
    const { row, refusal } = await readCorrectable(args);
    if (refusal) return refusal;

    await saveAdminReportLineEdits({
      edits: [{ id: args.entryId, removed: true }],
      reason: args.reason,
      ...provenance(actor),
    });

    const deleted = toEntryView(row, actor);

    return ok({ deleted }, `Deleted: ${entryLine(deleted)}`);
  },
});

export const correctDeclaredHoursTool = adminWriteTool({
  name: "admin_correct_declared_hours",
  title: "Correct declared hours",
  description: `Set the monthly declared hours of another member on a project that declares by the month. It replaces the month's figure, or enters one if there is none, and the member is notified with \`reason\`.

Read the current figure with \`admin_list_entries\` and \`includeDeclared: true\`. \`note\` replaces what the hours were for, so repeat the current one unless it should change. A submitted month refuses with \`PERIOD_LOCKED\`. The admin's own declared hours are changed on the Time page, not here.`,
  inputSchema: z
    .object({
      memberId,
      projectId: z.guid().describe("Project id from admin_get_directory."),
      month,
      minutes: z
        .number()
        .int()
        .min(1)
        .max(MCP_LIMITS.dailyHardLimitMinutes * 31),
      note: description,
      reason,
    })
    .strict(),
  outputSchema: z
    .object({
      entryId: z.string(),
      month: z.string(),
      minutes: z.number().int(),
      minutesText: z.string(),
      created: z.boolean(),
    })
    .strict(),
  async run(args, actor) {
    // The domain tells a correction from a member's own save by the two ids differing, so this
    // would go through as the latter and drop the reason.
    if (args.memberId === actor.member.id) {
      return fail(
        "VALIDATION",
        "These are the admin's own declared hours. They are changed on the Time page.",
      );
    }

    const saved = await saveMonthlyHourDeclaration({
      memberId: args.memberId,
      projectId: args.projectId,
      periodStart: parseDateOnly(`${args.month}-01`),
      minutes: args.minutes,
      note: args.note,
      adminModificationReason: args.reason,
      ...provenance(actor),
    });
    const minutesText = durationText(args.minutes, actor);

    return ok(
      {
        entryId: saved.timeEntryId,
        month: args.month,
        minutes: args.minutes,
        minutesText,
        created: saved.created,
      },
      `Declared hours for ${args.month} are now ${minutesText}.`,
    );
  },
});
