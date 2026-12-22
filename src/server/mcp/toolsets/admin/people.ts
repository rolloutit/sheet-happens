import { z } from "zod";

import { listProjectsForAdmin } from "@/src/server/projects";
import {
  listAssignmentRatesForAdmin,
  listMemberRatesForAdmin,
  type AdminRatePeriodRow,
} from "@/src/server/rates";
import { getTodayIsoInTimezone } from "@/src/server/time-tracking";

import { ok } from "../../results";
import { isoDate, noArguments } from "../../schemas/common";
import { adminReadTool, memberIds, projectIds } from "./shared";

export const getDirectoryTool = adminReadTool({
  name: "admin_get_directory",
  title: "Get people and projects",
  description: `List everyone in the company and every project, with the ids the other admin tools take.

Call this first for any question about other people. Deleted and anonymized members are left out; their past hours still appear, under the name they are stored with, in \`admin_report\` and \`admin_list_entries\`.

Also returns today's date in the admin's timezone. Dates in this API are never relative.`,
  inputSchema: noArguments,
  outputSchema: z
    .object({
      today: isoDate,
      timezone: z.string(),
      members: z.array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            email: z.string(),
            status: z.string(),
            profile: z.enum(["CONTRACTOR", "EMPLOYEE"]),
          })
          .strict(),
      ),
      projects: z.array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            status: z.string(),
            isInternal: z.boolean(),
            startsOn: isoDate.nullable(),
            endsOn: isoDate.nullable(),
          })
          .strict(),
      ),
    })
    .strict(),
  async run(_args, actor) {
    const [people, projects] = await Promise.all([
      listMemberRatesForAdmin(),
      listProjectsForAdmin(),
    ]);
    const structured = {
      today: getTodayIsoInTimezone(actor.member.timezone),
      timezone: actor.member.timezone,
      members: people.map((person) => ({
        id: person.memberId,
        name: person.memberName,
        email: person.memberEmail,
        status: person.memberStatus,
        profile: person.memberProfile,
      })),
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
        status: project.status,
        isInternal: project.isInternal,
        startsOn: project.startsOn,
        endsOn: project.endsOn,
      })),
    };

    return ok(structured, [
      `Today is ${structured.today} (${structured.timezone}).`,
      "Members:",
      ...structured.members.map(
        (member) => `${member.name}  ${member.profile}  ${member.status}  (${member.id})`,
      ),
      "Projects:",
      ...structured.projects.map(
        (project) => `${project.name}  ${project.status}  (${project.id})`,
      ),
    ]);
  },
});

const ratePeriod = z
  .object({
    validFrom: isoDate,
    validTo: isoDate.nullable(),
    hourlyRate: z.string(),
    currencyCode: z.string(),
  })
  .strict();

function toRatePeriod(period: AdminRatePeriodRow) {
  return {
    validFrom: period.validFrom,
    validTo: period.validTo,
    hourlyRate: period.hourlyRate,
    currencyCode: period.currencyCode,
  };
}

export const listRatesTool = adminReadTool({
  name: "admin_list_rates",
  title: "List hourly rates",
  description: `List hourly rates: each member's default rate periods, and the project-specific overrides.

An override wins over the default on its project while it is valid; a \`validTo\` of null means the rate is still running. Rates are personal pay data: quote them only to the admin who asked. They cannot be changed here.`,
  inputSchema: z.object({ memberIds, projectIds }).strict(),
  outputSchema: z
    .object({
      defaults: z.array(
        z
          .object({ memberId: z.string(), memberName: z.string(), periods: z.array(ratePeriod) })
          .strict(),
      ),
      projectOverrides: z.array(
        z
          .object({
            memberId: z.string(),
            memberName: z.string(),
            projectId: z.string(),
            projectName: z.string(),
            periods: z.array(ratePeriod),
          })
          .strict(),
      ),
    })
    .strict(),
  async run(args) {
    const [members, assignments] = await Promise.all([
      listMemberRatesForAdmin(),
      listAssignmentRatesForAdmin(),
    ]);
    const wantsMember = (id: string) => !args.memberIds || args.memberIds.includes(id);
    const structured = {
      defaults: members
        .filter((row) => wantsMember(row.memberId))
        .map((row) => ({
          memberId: row.memberId,
          memberName: row.memberName,
          periods: row.ratePeriods.map(toRatePeriod),
        })),
      projectOverrides: assignments
        .filter(
          (row) =>
            row.overrideRatePeriods.length > 0 &&
            wantsMember(row.memberId) &&
            (!args.projectIds || args.projectIds.includes(row.projectId)),
        )
        .map((row) => ({
          memberId: row.memberId,
          memberName: row.memberName,
          projectId: row.projectId,
          projectName: row.projectName,
          periods: row.overrideRatePeriods.map(toRatePeriod),
        })),
    };
    const periodText = (periods: z.infer<typeof ratePeriod>[]) =>
      periods
        .map(
          (period) =>
            `${period.hourlyRate} ${period.currencyCode} (${period.validFrom} – ${period.validTo ?? "now"})`,
        )
        .join(", ") || "no rate";

    return ok(structured, [
      ...structured.defaults.map((row) => `${row.memberName}: ${periodText(row.periods)}`),
      ...structured.projectOverrides.map(
        (row) => `${row.memberName} on ${row.projectName}: ${periodText(row.periods)}`,
      ),
    ]);
  },
});
