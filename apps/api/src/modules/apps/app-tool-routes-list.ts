// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE IN-TREE APP TOOLS A NATIVE APP RUNS: `POST /api/app-tools/<app>/<tool>`.
//
// The web runs an app's tool through `POST /api/apps/run-tool`, a route that takes
// the tool's name in its body. The native apps never call `/api/apps/*` (an app's
// own frame does), so each tool they need gets a route of its own, mounted under
// a literal path (app-tool-routes.ts): the route's path names the tool, nothing
// in the request can name another, and the native contract describes each one.
//
// Only the in-tree apps below, and only the tools their web screens run (the
// `runTool` / `/apps/run-tool` / `/apps/<app>/tools/<tool>` calls of
// apps/web/src/modules/{tickets,calendar,projects,contacts,settings/app-page}),
// plus the list, tree and options tools of their declarative settings pages. A
// tool another app installs (a bundled or custom app) has no route here: it
// answers 404. A tool-backed settings field (`{ tool: { get, set } }`) is
// reached through `/api/app-settings/<app>/<scope>` instead, which runs its tools,
// for the same built-in apps only (NATIVE_SETTINGS_APPS): another app's settings
// answer 404 there.
//
// PURE: no imports, so the contract generator can read it.

export interface NativeAppToolFamily {
  /** The app the tool belongs to, as the tool registry names it (`kernel` for contacts). */
  toolApp: string
  /** The app whose Off / restricted state gates the route (app-state-gate.ts). */
  stateApp: string
  /** The tools, as the tool registry names them (`inboxes.list`, `create_event`). */
  tools: readonly string[]
}

export const NATIVE_APP_TOOLS = {
  tickets: {
    toolApp: "tickets",
    stateApp: "tickets",
    tools: [
      // Inbox, ticket, composer and dialogs.
      "addNote",
      "assign",
      "categories.list",
      "clearFollowup",
      "close",
      "company_tickets",
      "convertToMail",
      "create",
      "deleteNote",
      "editNote",
      "ensureSummary",
      "get",
      "inboxCounts",
      "inboxes.list",
      "inboxes.update",
      "markRead",
      // The ticket's More sheet: merge this ticket into another, move it to an inbox
      // (the web reaches both through its bulk toolbar, /api/apps/tickets/bulk/*).
      "merge",
      "nudge",
      "pullMailReplyFromBanner",
      "regenerateSummary",
      "reopen",
      "reply",
      "search",
      // The inbox's bulk "Set B2B / B2C…" (the web's bulk toolbar runs it per ticket).
      "setAudience",
      "setCategory",
      "setFollowup",
      "setPriority",
      "setStatus",
      "setTeam",
      "teams.list",
      "ticketsMove",
      "templates.list",
      // Settings: inbox routing and ID segment blocks, API keys and categories lists.
      "apiKeys.create",
      "apiKeys.list",
      "apiKeys.revoke",
      "categories.archive",
      "categories.create",
      "categories.reorder",
      "categories.tree",
      "categories.update",
      "idSegment.get",
      "idSegment.set",
      "inboxes.create",
      "inboxes.disconnect",
    ],
  },
  calendar: {
    toolApp: "calendar",
    stateApp: "calendar",
    tools: [
      "create_event",
      "delete_event",
      "find_free_slots",
      "get_event",
      "list_accounts",
      "list_calendars",
      "list_events",
      "respond_to_invitation",
      "retry_import",
      "set_selected",
      "update_event",
    ],
  },
  projects: {
    toolApp: "projects",
    stateApp: "projects",
    tools: [
      // Task detail, capacity, timesheet, deals, reports, reconcile.
      "billing_terms_set",
      "budget_get",
      "capacity_get",
      "capacity_move",
      "client_report_get",
      "client_report_save_draft",
      "client_report_send",
      "client_reports_list",
      "company_work",
      "deals_search",
      "deals_update",
      "get",
      "labels.list",
      "reconcile_get",
      "task_time_get",
      "task_time_set",
      "time_plan_set",
      "time_settings_get",
      "timesheet_export",
      "timesheet_get",
      "update",
      // Settings: days off and labels lists.
      "days_off_list",
      "days_off_remove",
      "days_off_set",
      "labels.archive",
      "labels.create",
      "labels.reorder",
      "labels.tree",
      "labels.update",
    ],
  },
  contacts: {
    // Companies are kernel tools, behind the contacts app's state.
    toolApp: "kernel",
    stateApp: "contacts",
    tools: [
      "companies_find_duplicates",
      "companies_mark_not_same",
      "companies_merge",
      "companies_propose_from_contacts",
      "companies_read",
    ],
  },
  mail: {
    toolApp: "mail",
    stateApp: "mail",
    // listAccounts: the person's own mailboxes, for a ticket's "Convert to Mail".
    tools: ["convertToTicket", "listAccounts", "suppression_check"],
  },
} as const satisfies Record<string, NativeAppToolFamily>

export type NativeAppToolRouteApp = keyof typeof NATIVE_APP_TOOLS

/** The apps whose settings `/api/app-settings/:app/*` serves: the same built-in apps. */
export const NATIVE_SETTINGS_APPS: ReadonlySet<string> = new Set(Object.keys(NATIVE_APP_TOOLS))

/** Every route as `{ app, tool, path, toolName }`, in list order. */
export function nativeAppToolRoutes(): Array<{
  app: NativeAppToolRouteApp
  tool: string
  /** The mounted path, `/api/app-tools/<app>/<tool>`. */
  path: string
  /** What executeTool runs: `<toolApp>:<tool>`. */
  toolName: string
  stateApp: string
}> {
  return (Object.keys(NATIVE_APP_TOOLS) as NativeAppToolRouteApp[]).flatMap((app) => {
    const family: NativeAppToolFamily = NATIVE_APP_TOOLS[app]
    return family.tools.map((tool) => ({
      app,
      tool,
      path: `/api/app-tools/${app}/${tool}`,
      toolName: `${family.toolApp}:${tool}`,
      stateApp: family.stateApp,
    }))
  })
}
