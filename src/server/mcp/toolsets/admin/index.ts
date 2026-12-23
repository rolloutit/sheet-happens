import type { Toolset } from "../../registry";
import type { McpToolScope } from "../../scopes";
import type { McpTool } from "../../tool";

import { correctDeclaredHoursTool, correctEntryTool, deleteEntryTool } from "./corrections";
import { listEntriesTool, reportTool } from "./hours";
import { attendanceTool, leaveBalancesTool, listLeaveTool } from "./leave";
import { getDirectoryTool, listRatesTool } from "./people";
import {
  acceptInvoiceTool,
  approveTimesheetTool,
  getTimesheetTool,
  listTimesheetsTool,
  rejectInvoiceTool,
  rejectTimesheetTool,
} from "./timesheets";

/**
 * The `admin` toolset: everyone's hours, for a member who is an admin with an authenticator app.
 *
 * Left out on purpose: payslips and sick notes, the contents of invoice files, changing rates or
 * roles, and marking a timesheet as paid. Fixed order, for the reason `toolsets/time` gives.
 */
const TOOLS: readonly McpTool[] = [
  getDirectoryTool,
  listEntriesTool,
  reportTool,
  listRatesTool,
  listTimesheetsTool,
  getTimesheetTool,
  listLeaveTool,
  leaveBalancesTool,
  attendanceTool,
  correctEntryTool,
  deleteEntryTool,
  correctDeclaredHoursTool,
  approveTimesheetTool,
  rejectTimesheetTool,
  acceptInvoiceTool,
  rejectInvoiceTool,
];

export const adminToolset: Toolset = {
  id: "admin",
  requiredScope: "admin:read",
  toolScopes: Object.fromEntries(TOOLS.map((tool) => [tool.name, tool.scope])) as Readonly<
    Record<string, McpToolScope>
  >,
  /*
   * `resolveMcpActor` already drops the admin scopes for anyone else. Asked again here so that no
   * single mistake in the scope handling can show a member these tools.
   */
  isAllowed: (actor) => actor.isAdmin,
  register(server, actor) {
    for (const tool of TOOLS) {
      if (!actor.scopes.has(tool.scope)) continue;

      tool.register(server, actor);
    }
  },
};

export const ADMIN_TOOL_NAMES = TOOLS.map((tool) => tool.name);
