// SPDX-License-Identifier: FSL-1.1-ALv2
import type { Context } from "hono"
import type { AppEnv } from "~/app-env"
import { extractRlsContext } from "~/lib/request-rls"
import { success } from "~/lib/response"
import { getRequestSignal } from "~/middleware/request-timeout"
import { executeTool } from "~/modules/apps/execute-tool"
import { restToolCall } from "~/modules/apps/rest-tool-call"

/**
 * Runs one tool for a REST request as a person's click and answers it: the tool's
 * data, or `{ blocked }` when it parked for approval. The ONE body of
 * `POST /api/apps/run-tool` and of every `POST /api/app-tools/<app>/<tool>`
 * (app-tool-routes.ts): same provenance, scopes, approval gates, audit and errors
 * (executeTool throws a tool's refusal with its status).
 */
export async function runToolForRest(
  c: Context<AppEnv>,
  toolName: string,
  body: Record<string, unknown>,
) {
  const call = await restToolCall(c, body.threadId)
  const result = await executeTool({
    toolName,
    orgId: c.get("orgId"),
    actor: extractRlsContext(c),
    threadId: call.threadId,
    params: body.params ?? {},
    origin: call.origin,
    signal: getRequestSignal(c),
  })
  return success(c, result.blocked ? { blocked: result.blocked } : result.data)
}
