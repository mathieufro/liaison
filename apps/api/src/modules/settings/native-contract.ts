// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the AI settings (ai-models-routes.ts,
// ai-keys-routes.ts) and the credit reads (agent/credits/credit-routes.ts):
// providers and their keys, the models switched on and Auto, the transcription
// model, conversation history, the model picker's list, the balance, the
// transactions and the usage. Answers are read off ai-models-admin.ts
// (getAiModelsState, addedView, serverView, patchAiModels), assist
// transcription settings, agent/context/history-settings.ts,
// agent/credits/credit-meter.ts (AvailableModel) and managed-money.ts
// (ManagedBalance, withMultiplier).
//
// The managed edition answers credits where a self-hosted server answers money:
// a model carries `multiplier` instead of its prices, the balance and usage carry
// `mode: "managed"`. Both shapes are declared here (the fields of the other one
// optional). A key is write-only: no answer carries it.
import {
  blockedHostsPatchSchema,
  historySettingsPatchSchema,
  reasoningLevelSchema,
  transcriptionSettingsPatchSchema,
} from "@liaison/shared"
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"

const timestamp = nativeTimestamp
const money = z.string()

const reasoning = z.object({
  allowedLevels: z.array(reasoningLevelSchema),
  defaultLevel: reasoningLevelSchema,
})

const blockedHosts = z.object({
  hosts: z.array(z.string()),
  isDefault: z.boolean(),
  defaultHosts: z.array(z.string()),
})

/** A model on the AI models page: a native row or an added one (OpenRouter, an org server). */
const adminModel = z.object({
  key: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  displayName: z.string(),
  upstreamId: z.string().optional(),
  serverId: z.string().optional(),
  enabled: z.boolean(),
  native: z.boolean(),
  available: z.boolean(),
  contextWindow: z.number().int().nullable(),
  /** Self-hosted: list prices per million tokens. */
  inputCostPerM: money.nullable().optional(),
  outputCostPerM: money.nullable().optional(),
  /** Managed: the cost against Auto's model instead of prices. */
  multiplier: z.number().nullable().optional(),
  tools: z.boolean(),
  reasoning,
  unavailableSince: timestamp.nullable().optional(),
  priceUpdatedAt: timestamp.nullable().optional(),
})

export const aiModelsStateSchema = z.object({
  providers: z.array(
    z.object({
      provider: z.string(),
      label: z.string(),
      keySet: z.boolean(),
      usable: z.boolean(),
      maskedHint: z.string().optional(),
    }),
  ),
  servers: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      baseURL: z.string(),
      keySet: z.boolean(),
      addedAt: timestamp,
    }),
  ),
  auto: z.object({ modelKey: z.string().nullable(), resolvedKey: z.string().nullable() }),
  defaultReasoningLevel: reasoningLevelSchema.nullable(),
  blockedHosts,
  models: z.array(adminModel),
  /** A demo visitor workspace: every write is refused, the page is read-only. */
  demoLocked: z.boolean(),
})

/** PATCH /api/settings/ai/models (ai-models-admin.ts validates with it). */
export const aiModelsPatchSchema = z.strictObject({
  enable: z.array(z.string().min(1).max(200)).max(500).optional(),
  disable: z.array(z.string().min(1).max(200)).max(500).optional(),
  autoModelKey: z.string().min(1).max(200).nullable().optional(),
  // The level of a turn that asks for none; null restores the built-in default.
  defaultReasoningLevel: reasoningLevelSchema.nullable().optional(),
  // The OpenRouter hosts this org's requests never reach; null restores
  // the instance default (LIAISON_OPENROUTER_IGNORE_HOSTS).
  blockedHosts: blockedHostsPatchSchema.optional(),
})

const transcriptionViewSchema = z.object({
  available: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      provider: z.string(),
      /** Self-hosted: list price. */
      pricePerMinuteUsd: z.number().optional(),
      /** Managed: credits a minute of dictation costs. */
      creditsPerMinute: z.number().optional(),
    }),
  ),
  current: z.string().nullable(),
  default: z.string(),
})

const historyView = z.object({
  budgetTokens: z.number().int().nullable(),
  defaultBudgetTokens: z.number().int(),
  minBudgetTokens: z.number().int(),
  maxBudgetTokens: z.number().int(),
  warmCompaction: z.boolean(),
})

function route(c: Omit<NativeRouteContract, "auth">) {
  registerNativeRoute({ ...c, auth: "bearer" })
}

route({
  method: "GET",
  path: "/api/settings/ai/models",
  operationId: "getAiModels",
  summary: "The AI models page: providers and whether each has a key, servers, models, Auto.",
  response: aiModelsStateSchema,
})

route({
  method: "PATCH",
  path: "/api/settings/ai/models",
  operationId: "updateAiModels",
  summary: "Switches models on and off, chooses Auto, the default reasoning level, blocked hosts.",
  requestBody: aiModelsPatchSchema,
  response: z.object({
    disabled: z.array(z.string()),
    autoModelKey: z.string().nullable(),
    resolvedKey: z.string().nullable(),
    defaultReasoningLevel: reasoningLevelSchema.nullable(),
    blockedHosts,
  }),
})

route({
  method: "GET",
  path: "/api/settings/ai/keys",
  operationId: "listAiKeys",
  summary: "The provider keys stored for the workspace, masked.",
  response: z.array(
    z.object({ provider: z.string(), maskedHint: z.string(), validatedAt: timestamp }),
  ),
})

route({
  method: "POST",
  path: "/api/settings/ai/keys",
  operationId: "saveAiKey",
  summary:
    "Checks a provider key with the provider, then stores it encrypted (write-only: the answer names its last characters). Takes an Idempotency-Key.",
  requestBody: z.object({
    /** anthropic, openai, google, mistral or openrouter. */
    provider: z.string(),
    apiKey: z.string().min(1),
  }),
  response: z.object({ provider: z.string(), maskedHint: z.string(), validatedAt: timestamp }),
})

route({
  method: "POST",
  path: "/api/settings/ai/keys/:provider/validate",
  operationId: "revalidateAiKey",
  summary: "Checks the stored key of a provider with the provider again.",
  pathParams: z.object({ provider: z.string() }),
  response: z.object({ provider: z.string(), validatedAt: timestamp }),
})

route({
  method: "DELETE",
  path: "/api/settings/ai/keys/:provider",
  operationId: "deleteAiKey",
  summary:
    "Removes a provider's key (refused while Auto runs a model on it, unless it is the last key: 409 auto_model).",
  pathParams: z.object({ provider: z.string() }),
  status: 204,
  response: null,
  errors: { 409: ["auto_model"] },
})

route({
  method: "DELETE",
  path: "/api/settings/ai/models/:key{.+}",
  operationId: "removeAiModel",
  summary:
    "Removes an added model (OpenRouter or a server's); a built-in one is switched off instead (400), Auto's is refused (409 auto_model).",
  pathParams: z.object({ key: z.string() }),
  status: 204,
  response: null,
  errors: { 409: ["auto_model"] },
})

route({
  method: "GET",
  path: "/api/settings/ai/openrouter/catalogue",
  operationId: "listOpenRouterCatalogue",
  summary:
    "OpenRouter's models (`?q`, `?toolsOnly`), whether each is added and can be (412 openrouter_key_required without a key).",
  query: z.object({ q: z.string().optional(), toolsOnly: z.enum(["true", "false"]).optional() }),
  response: z.object({
    models: z.array(
      z.object({
        upstreamId: z.string(),
        displayName: z.string(),
        contextWindow: z.number().int(),
        /** Self-hosted: list prices per million tokens. */
        inputCostPerM: money.nullable().optional(),
        outputCostPerM: money.nullable().optional(),
        /** Managed: the cost against Auto's model instead of prices. */
        multiplier: z.number().nullable().optional(),
        tools: z.boolean(),
        reasoningEfforts: z.array(z.enum(["low", "medium", "high"])),
        canDisableReasoning: z.boolean(),
        added: z.boolean(),
        addable: z.boolean(),
        notAddableReason: z.string().optional(),
      }),
    ),
  }),
  errors: { 412: ["openrouter_key_required"], 502: ["openrouter_unavailable"] },
})

route({
  method: "POST",
  path: "/api/settings/ai/openrouter/models",
  operationId: "addOpenRouterModel",
  summary:
    "Adds an OpenRouter model after a test call; answers its row as the models page lists it.",
  requestBody: z.strictObject({ upstreamId: z.string().min(1).max(180) }),
  status: 201,
  response: adminModel,
})

route({
  method: "POST",
  path: "/api/settings/ai/servers",
  operationId: "addAiServer",
  summary:
    "Adds the workspace's own model server (an OpenAI-compatible address, its key write-only). Takes an Idempotency-Key.",
  requestBody: z.strictObject({
    name: z.string().trim().min(1).max(80),
    baseURL: z.string().trim().min(1).max(500),
    apiKey: z.string().min(1).max(4000).optional(),
  }),
  status: 201,
  response: z.object({
    id: z.string(),
    name: z.string(),
    baseURL: z.string(),
    addedAt: timestamp,
    keySet: z.boolean(),
  }),
})

route({
  method: "DELETE",
  path: "/api/settings/ai/servers/:id",
  operationId: "removeAiServer",
  summary: "Removes a model server and its models (refused while one runs Auto: 409 auto_model).",
  pathParams: z.object({ id: z.string() }),
  status: 204,
  response: null,
  errors: { 409: ["auto_model"] },
})

route({
  method: "GET",
  path: "/api/settings/ai/transcription",
  operationId: "getTranscriptionSettings",
  summary: "The models dictation can use and the one chosen.",
  response: transcriptionViewSchema,
})

route({
  method: "PATCH",
  path: "/api/settings/ai/transcription",
  operationId: "setTranscriptionModel",
  summary: "Chooses dictation's model (null: the default).",
  requestBody: transcriptionSettingsPatchSchema,
  response: transcriptionViewSchema,
})

route({
  method: "GET",
  path: "/api/settings/ai/history",
  operationId: "getHistorySettings",
  summary: "When conversations are summarised, and warm-cache compaction.",
  response: historyView,
})

route({
  method: "PATCH",
  path: "/api/settings/ai/history",
  operationId: "setHistorySettings",
  summary: "Changes when conversations are summarised (null: the default).",
  requestBody: historySettingsPatchSchema,
  response: historyView,
})

route({
  method: "GET",
  path: "/api/credits/models",
  operationId: "listAvailableModels",
  summary: "The models the person can pick (their provider has a key), and what Auto runs.",
  response: z.object({
    autoModelKey: z.string().nullable(),
    autoResolvedKey: z.string().nullable(),
    autoReasoningLevel: reasoningLevelSchema,
    defaultReasoningLevel: reasoningLevelSchema.nullable(),
    /** A demo visitor workspace: its one model is fixed (pickers show it read-only). */
    demoLocked: z.boolean(),
    models: z.array(
      z.object({
        key: z.string(),
        /** Same as `key`, for older clients. */
        modelId: z.string(),
        provider: z.string(),
        providerLabel: z.string(),
        displayName: z.string(),
        tierMinimum: z.string(),
        autoEligible: z.boolean(),
        contextWindow: z.number().int(),
        inputCostPerM: money.nullable().optional(),
        outputCostPerM: money.nullable().optional(),
        multiplier: z.number().nullable().optional(),
        reasoning,
        tools: z.boolean(),
      }),
    ),
  }),
})

route({
  method: "GET",
  path: "/api/credits/balance",
  operationId: "getCreditBalance",
  summary:
    "The workspace's balance: money and allowance (self-hosted), or credits and the period's use (`mode: managed`).",
  response: z.object({
    mode: z.literal("managed").optional(),
    tier: z.string(),
    // self-hosted
    included: money.optional(),
    purchased: money.optional(),
    currency: z.string().optional(),
    includedAllowance: money.optional(),
    resetDate: z.string().nullable().optional(),
    // managed
    credits: z.object({ included: money, purchased: money, total: money }).optional(),
    period: z
      .object({
        start: timestamp.nullable(),
        end: timestamp.nullable(),
        availableThisPeriod: money,
        usedThisPeriod: money,
        usedPercent: z.number(),
      })
      .optional(),
  }),
})

route({
  method: "GET",
  path: "/api/credits/transactions",
  operationId: "listCreditTransactions",
  summary: "Credit and spend lines, newest first (people with billing read see everyone's).",
  query: z.object({
    cursor: z.string().optional(),
    limit: z.string().optional(),
    userId: z.string().optional(),
    model: z.string().optional(),
    type: z.string().optional(),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
  }),
  response: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        amount: money,
        model: z.string().nullable(),
        inputTokens: z.number().int().nullable().optional(),
        outputTokens: z.number().int().nullable().optional(),
        userId: z.string().nullable(),
        userName: z.string().nullable(),
        description: z.string().nullable(),
        createdAt: timestamp,
      }),
    ),
    cursor: z.string().nullable(),
    hasMore: z.boolean(),
  }),
})

route({
  method: "GET",
  path: "/api/credits/usage",
  operationId: "getCreditUsage",
  summary: "Spend by day, week or month between two days, by model.",
  query: z.object({
    period: z.enum(["daily", "weekly", "monthly"]),
    from: z.string(),
    to: z.string(),
    userId: z.string().optional(),
  }),
  response: z.object({
    mode: z.literal("managed").optional(),
    buckets: z.array(
      z.object({ date: z.string(), total: money, models: z.record(z.string(), money) }),
    ),
    totalCost: money.optional(),
    totalCredits: money.optional(),
  }),
})

const googleIntegrationSummary = z.object({
  provider: z.literal("google"),
  configured: z.boolean(),
  /** `org`: the workspace's own client; `deployment`: the server's default; null: none. */
  configurationSource: z.enum(["org", "deployment"]).nullable(),
  /** The tail of the client id (`...abc1234`), never the id or the secret. */
  clientIdHint: z.string().optional(),
})

route({
  method: "GET",
  path: "/api/settings/integrations/google",
  operationId: "getGoogleIntegration",
  summary:
    "The workspace's Google client for Gmail and Calendar: where it comes from and its id's " +
    "tail. Org admins only (kernel:org:admin, 403 otherwise).",
  response: googleIntegrationSummary,
})

route({
  method: "DELETE",
  path: "/api/settings/integrations/google",
  operationId: "removeGoogleIntegration",
  summary:
    "Remove the workspace's own Google client (the server's default applies again, if any); " +
    "answers the summary as GET does. Org admins only (403 otherwise).",
  response: googleIntegrationSummary,
})
