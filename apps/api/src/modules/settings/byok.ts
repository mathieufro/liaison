// SPDX-License-Identifier: FSL-1.1-ALv2
// The model providers an organization can bring its own key for, and their
// names as people read them. One list for the key routes and the secret card.

import type { Context } from "hono"
import { createMiddleware } from "hono/factory"
import type { AppEnv } from "~/app-env"
import { isManagedEdition } from "~/lib/edition"
import { loadDemoOrg } from "~/modules/demo/demo-org"
import { demoSpendMessage, isVisitorDemoOrg } from "~/modules/demo/demo-spend"

export const BYOK_PROVIDERS = ["anthropic", "openai", "google", "mistral", "openrouter"] as const
export type ByokProvider = (typeof BYOK_PROVIDERS)[number]

export const BYOK_PROVIDER_NAMES: Record<ByokProvider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  mistral: "Mistral",
  openrouter: "OpenRouter",
}

/**
 * A demo VISITOR workspace runs on the demo's model alone: its model settings
 * (models, Auto, reasoning level, history budget) and its own model keys are
 * fixed, and the refusal (403 `demo_models_locked`) says that a workspace of
 * one's own is where a key of one's own goes. Null for every other org, without
 * a query on a deployment that is not a demo box.
 */
export async function demoModelsRefusal(
  orgId: string,
): Promise<{ message: string; code: "demo_models_locked" } | null> {
  if (!(await isVisitorDemoOrg(orgId))) return null
  const { locale } = await loadDemoOrg(orgId)
  return { message: demoSpendMessage("demo_models_locked", locale), code: "demo_models_locked" }
}

/**
 * Where an organization may not save its own provider key, add or check one,
 * or add an own model server or one of its models. Reading and removing stay
 * allowed. The managed edition runs every model call on the server's own keys
 * and meters it in credits (403 `managed_no_byok`, decided per request:
 * lib/edition.ts); a demo visitor workspace runs on the demo's model (403
 * `demo_models_locked`).
 */
export const refuseByokSaves = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "DELETE") {
    const refused = await refuseByokSave(c)
    if (refused) return refused
  }
  await next()
})

/** The refusal of a save of an own provider key, or null where keys are saved. */
export async function refuseByokSave(c: Context<AppEnv>): Promise<Response | null> {
  if (isManagedEdition()) {
    return c.json(
      {
        error: {
          message:
            "This service runs models on its own keys: your own keys and servers are not used.",
          code: "managed_no_byok",
        },
      },
      403,
    )
  }
  const demo = await demoModelsRefusal(c.get("orgId"))
  return demo ? c.json({ error: demo }, 403) : null
}
