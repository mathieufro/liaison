// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The first path segments of Liaison's own web pages. An app's tabs live at
 * `/<app name>` and a sandboxed app may navigate anywhere under that prefix, so
 * an app named after one of these would own a Liaison page: `/login/magic`
 * signs in with the link it carries on load, `/auth/device` approves a device.
 * Every segment here is refused as an app name at install, and the frame's
 * `navigate` refuses a target under one of them.
 *
 * Kept in step with the routes of `apps/web/src/App.tsx` and the kernel's tab
 * URL patterns by `apps/web/src/framework/reserved-web-routes.test.ts`, which
 * fails when a new top-level route is added without being reserved here.
 */
export const RESERVED_WEB_ROUTE_SEGMENTS = [
  // Signed-out pages (App.tsx), several of which act on load.
  "login",
  "register",
  "reset-password",
  "auth",
  "demo",
  // A one-time link that connects the signed-in member's own account on load.
  "connect",
  // The page a person outside opens from a signing or acceptance link (`/a#t=...`).
  "a",
  // The client portal (`/portal`, its sign-in and its own shell), for people outside.
  "portal",
  // The kernel's own tabs.
  "threads",
  "sessions",
  "import-sessions",
  "settings",
  "work",
  "chats",
  "approvals",
  "search",
  "detail",
  "agents",
  // The Help tab (`/help`) and the docs bundle it reads (`/help-docs/`, static files).
  "help",
  "help-docs",
  // The kernel's dashboard tab (`/dashboard/:id`) and its list, and the
  // agent's own data store namespace (`agent`), which no app may own.
  "agent",
  "dashboard",
  "dashboards",
  // One dashboard table, full width (`/dashboard-table/:id`).
  "dashboard-table",
  // The kernel's app builder tab (`/apps/builder/:draftId`).
  "apps",
  // A call's transcript (`/call-transcript/:id`), opened from the call card.
  "call-transcript",
  // A staff signer's own Read and sign tab (`/sign/:id`), which mints a signing link on load.
  "sign",
  // The server's API prefix: a tab URL under it would reload into the API.
  "api",
] as const

const RESERVED = new Set<string>(RESERVED_WEB_ROUTE_SEGMENTS)

/** Is `segment` the first path segment of a Liaison page, and so not a valid app name? */
export function isReservedWebRouteSegment(segment: string): boolean {
  return RESERVED.has(segment)
}
