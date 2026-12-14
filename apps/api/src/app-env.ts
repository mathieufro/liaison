// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The request context every Hono router of the API shares. A leaf module on purpose: routers import
// this type, not app.ts, which imports every router; an import of app.ts from a router would make
// the whole API one import cycle, and every type check of any file a check of all of them.

import type { Scope } from "~/modules/permissions/types"

export type AppEnv = {
  Variables: {
    userId: string
    orgId: string
    roles: string[]
    scopes: Scope[]
    dimensionGrants: Record<string, string[]>
    authVersion: number
    permissionVersion: number
    // True when the bearer token belongs to a restricted (device-flow) session:
    // such a session mints no further credential (auth/session-ceiling.ts).
    sessionRestricted?: boolean
    // True on the session of an administrator whose org requires a second factor
    // they have not set up yet: it may only enroll (auth/admin-second-factor.ts).
    secondFactorRequired?: boolean
    // The sign-in session the bearer token came from (its `sid`), when it has
    // one. A WebSocket ticket carries it so the socket closes when it ends.
    sessionId?: string
    // Phase 12: set by mcpAuthMiddleware for MCP transport requests only.
    mcpConnectionId?: string
    // Set by mcpAuthMiddleware only when the resolved MCP connection is bound
    // to a kernel.agents row; absent for a legacy (grantor-only) connection.
    mcpAgentId?: string
    logger?: { child: (bindings: Record<string, unknown>) => unknown }
    // The request's id (middleware/request-id.ts): the client's X-Request-Id
    // when acceptable, else minted; echoed in the answer and logged as reqId.
    requestId?: string
    // Set by requestTimeout(): aborts when the request budget expires OR the
    // client hangs up. Routes pass it into cancellable work (executeTool) so an
    // abandoned caller releases its sandbox worker instead of holding it to the
    // pool's own kill timer. Read it via getRequestSignal().
    requestSignal?: AbortSignal
    // Set by userRateLimiter once it has spent a token for this request, so a
    // path matching two mounts is not charged twice.
    userRateLimitChecked?: boolean
    // Same, for the per-org limiter.
    orgRateLimitChecked?: boolean
    // Set by a route answering 503 because one of OUR own dependencies is down
    // (database, Redis, search, maintenance), not an outside upstream: the access
    // log keeps that 503 at error (lib/own-dependency-down.ts).
    ownDependencyDown?: boolean
    // Set by portalAuthMiddleware on /api/portal/* only: the client a portal
    // token names. Never set together with userId: no member route reads it.
    portal?: { orgId: string; userId: string }
  }
}
