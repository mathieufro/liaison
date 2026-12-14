// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * `POST /api/app-tools/<app>/<tool>`: one route per in-tree app tool a native app
 * runs (app-tool-routes-list.ts), outside `/api/apps/*`.
 *
 * Each route is mounted under its literal path, so `c.req.routePath` is the path
 * the native contract names and no part of the request (path, body or query)
 * chooses the tool: the route does. Its body is `{ params, threadId? }`, the body
 * of `POST /api/apps/run-tool` without `toolName`, and it runs the same function
 * (`runToolForRest`): the caller's scopes, the approval gates (a parked call
 * answers `{ blocked }`), the audit and the tool's own errors are run-tool's.
 *
 * app.ts mounts it behind `authMw`, `orgLimiter` and, per app, the app state gate
 * (`kernelPrefixStateGate(stateApp)`: an app turned Off answers 410, a person a
 * restricted app is restricted away from 403). A write the app may send again
 * carries an `Idempotency-Key` header (lib/client-request-key.ts): the same key
 * answers a minimal replay of the first call (ids, `{ blocked: { approvalRequestId } }`)
 * and runs nothing; a read-only tool refuses the header. Any other path under
 * `/api/app-tools` answers 404 `unknown_app_tool`: a bundled or custom app's tool,
 * an unlisted tool, a different spelling, an encoded separator or a dot segment.
 */
import { Hono } from "hono"
import type { AppEnv } from "~/app-env"
import { clientRequestKeyMiddleware, refuseClientRequestKey } from "~/lib/client-request-key"
import { nativeAppToolRoutes } from "~/modules/apps/app-tool-routes-list"
import { nativeToolIsReadOnly } from "~/modules/apps/app-tools-native-contract"
import { runToolForRest } from "~/modules/apps/rest-run-tool"

export const appToolRoutes = new Hono<AppEnv>()

for (const route of nativeAppToolRoutes()) {
  // A write takes an Idempotency-Key; a read refuses one (nothing to dedupe, nothing kept).
  const keyed = nativeToolIsReadOnly(route.toolName)
    ? refuseClientRequestKey
    : clientRequestKeyMiddleware
  appToolRoutes.post(`/${route.app}/${route.tool}`, keyed, async (c) => {
    const raw = (await c.req.json().catch(() => ({}))) as unknown
    const body =
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {}
    return runToolForRest(c, route.toolName, body)
  })
}

appToolRoutes.all("*", (c) =>
  c.json(
    {
      error: {
        message: "No such app tool. Only the listed tools of built-in apps run here.",
        code: "unknown_app_tool",
      },
    },
    404,
  ),
)
