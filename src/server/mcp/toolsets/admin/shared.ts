import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";

import type { McpActor } from "../../actor";
import { recordMcpAdminRead } from "../../audit";
import { MCP_LIMITS } from "../../config";
import { fail, runTool } from "../../results";
import {
  READ_ONLY_ANNOTATIONS,
  REQUIRES_USER_INTERACTION,
  UPDATE_ANNOTATIONS,
  type McpTool,
} from "../../tool";
import { inclusiveDaySpan } from "../time/shared";

export const memberId = z
  .guid()
  .describe("Member id from admin_get_directory. Names are not accepted.");

export const memberIds = z
  .array(memberId)
  .min(1)
  .max(100)
  .describe("Optional. Only these members, by id from admin_get_directory. Omit for everyone.")
  .optional();

export const projectIds = z
  .array(z.guid())
  .min(1)
  .max(100)
  .describe("Optional. Only these projects, by id from admin_get_directory. Omit for all.")
  .optional();

export const month = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM.")
  .describe("Calendar month as YYYY-MM.");

export const page = z.number().int().min(1).default(1).describe("Page number, starting at 1.");

export const timesheetId = z.guid().describe("Timesheet id from admin_list_timesheets.");

export const invoiceId = z.guid().describe("Invoice id from admin_get_timesheet.");

export const reason = z
  .string()
  .trim()
  .min(3)
  .max(MCP_LIMITS.reasonMaxLength)
  .describe(
    `Why, in the admin's own words. Sent to the member and kept in the audit log. 3-${MCP_LIMITS.reasonMaxLength} characters. Ask the admin if they gave none; never invent one.`,
  );

/** Money stays the decimal string the database holds: a float would round it. */
export const currencyTotal = z.object({ currencyCode: z.string(), amount: z.string() }).strict();

type AdminToolDefinition<In extends z.ZodType, Out extends z.ZodType> = {
  name: string;
  title: string;
  description: string;
  inputSchema: In;
  outputSchema: Out;
  run: (args: z.output<In>, actor: McpActor) => Promise<CallToolResult>;
};

/**
 * A read that reaches other members' data. Each call is written to the audit log before it runs, so
 * no path can return someone's hours or rates without leaving a trace.
 */
export function adminReadTool<In extends z.ZodType, Out extends z.ZodType>(
  tool: AdminToolDefinition<In, Out>,
): McpTool {
  return {
    name: tool.name,
    scope: "admin:read",
    register(server, actor) {
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          // Erased: the SDK's overloads cannot infer through a generic schema. It still validates
          // against this very schema before calling, which is what makes the cast below true.
          inputSchema: tool.inputSchema as z.ZodType,
          outputSchema: tool.outputSchema as z.ZodType,
          annotations: READ_ONLY_ANNOTATIONS,
        },
        async (args) =>
          runTool(tool.name, async () => {
            await recordMcpAdminRead(actor, { tool: tool.name, args });

            return tool.run(args as z.output<In>, actor);
          }),
      );
    },
  };
}

/**
 * A write that touches another member. The domain function writes the audit row. Every one needs a
 * human click in the client: these decide somebody else's hours or pay, and none has an undo here.
 */
export function adminWriteTool<In extends z.ZodType, Out extends z.ZodType>(
  tool: AdminToolDefinition<In, Out>,
): McpTool {
  return {
    name: tool.name,
    scope: "admin:write",
    register(server, actor) {
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: tool.description,
          // Erased: the SDK's overloads cannot infer through a generic schema. It still validates
          // against this very schema before calling, which is what makes the cast below true.
          inputSchema: tool.inputSchema as z.ZodType,
          outputSchema: tool.outputSchema as z.ZodType,
          annotations: UPDATE_ANNOTATIONS,
          _meta: REQUIRES_USER_INTERACTION,
        },
        async (args) => runTool(tool.name, () => tool.run(args as z.output<In>, actor)),
      );
    },
  };
}

/** The range checks every dated admin read shares; `null` when the range is fine. */
export function refuseRange(from: string, to: string, maxDays: number): CallToolResult | null {
  if (to < from) {
    return fail("VALIDATION", "`to` is earlier than `from`. Give the range in order.", {
      from,
      to,
    });
  }

  const requestedDays = inclusiveDaySpan(from, to);

  return requestedDays > maxDays
    ? fail(
        "RANGE_TOO_LARGE",
        `A range may span at most ${maxDays} days and this one spans ${requestedDays}. Ask for a narrower one.`,
        { requestedDays, maxDays },
      )
    : null;
}
