// SPDX-License-Identifier: FSL-1.1-ALv2
/**
 * The native apps' HTTP contract: `apps/native/contract/openapi.json`,
 * generated from the routes listed in `apps/native/contract/routes.json` and
 * the schemas each one registers beside its handler
 * (apps/api/src/lib/native-contract.ts).
 *
 *   bun run native:contract          write openapi.json
 *   bun run native:contract:check    exit 1 when the committed file is stale (CI guard)
 *
 * The output is deterministic: object keys sorted at every level, paths and
 * methods sorted, so a check compares bytes. Loading a registration imports
 * only zod and @liaison/shared, never the server.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { WS_CLOSE, WS_CONTRACT_SCHEMAS } from "@liaison/shared"
import { z } from "zod"
import {
  declaredStatuses,
  isRawRequestBody,
  type NativeRouteContract,
  nativeErrorFieldsSchema,
  nativeMessageSchemas,
  nativeRouteContract,
  nativeRouteContracts,
} from "../apps/api/src/lib/native-contract"

const ROOT = join(import.meta.dir, "..")
export const ROUTES_FILE = join(ROOT, "apps/native/contract/routes.json")
export const OPENAPI_FILE = join(ROOT, "apps/native/contract/openapi.json")

export interface RouteList {
  title: string
  version: string
  routes: Array<{ method: string; path: string; source: string }>
}

export function readRouteList(file = ROUTES_FILE): RouteList {
  return JSON.parse(readFileSync(file, "utf8")) as RouteList
}

/** Imports each listed route's registration file, then returns the listed contracts in list order. */
export async function loadContracts(list: RouteList): Promise<NativeRouteContract[]> {
  for (const source of new Set(list.routes.map((r) => r.source))) {
    const file = join(ROOT, source)
    if (!existsSync(file)) throw new Error(`native contract: source ${source} does not exist`)
    await import(file)
  }
  const missing = list.routes.filter((r) => !nativeRouteContract(r.method, r.path))
  if (missing.length > 0) {
    throw new Error(
      `native contract: listed but not registered: ${missing.map((r) => `${r.method} ${r.path} (${r.source})`).join(", ")}`,
    )
  }
  const listed = new Set(list.routes.map((r) => `${r.method.toUpperCase()} ${r.path}`))
  const unlisted = nativeRouteContracts().filter((c) => !listed.has(`${c.method} ${c.path}`))
  if (unlisted.length > 0) {
    throw new Error(
      `native contract: registered but not in routes.json: ${unlisted.map((c) => `${c.method} ${c.path}`).join(", ")}`,
    )
  }
  return list.routes.map((r) => nativeRouteContract(r.method, r.path) as NativeRouteContract)
}

/**
 * Both sides are emitted in zod's `input` mode. For these schemas (no
 * transforms) it equals the output, except that an object stays open
 * (no `additionalProperties: false`): a field the server adds later is not a
 * breaking change for an app already installed. The test-time check in
 * lib/native-contract.ts still refuses a field the contract does not declare.
 */
function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "throw",
  }) as Record<string, unknown>
  return rest
}

/** Hono `:param` (or `:param{regex}`) to OpenAPI `{param}`. */
const openApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)(?:\{[^}]*\})?/g, "{$1}")

/**
 * The path's `:params`, the declared query parameters and headers, as OpenAPI parameters. Path
 * parameters are listed only for a contract that types them (`pathParams`), so
 * a route that declares neither renders exactly as it did before these fields.
 */
function parameters(contract: NativeRouteContract): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const declared = contract.pathParams?.shape
  for (const [, name] of declared ? contract.path.matchAll(/:([A-Za-z0-9_]+)/g) : []) {
    const schema = declared?.[name] as z.ZodType | undefined
    out.push({
      name,
      in: "path",
      required: true,
      schema: schema ? jsonSchema(schema) : { type: "string" },
    })
  }
  for (const [name, schema] of Object.entries(contract.query?.shape ?? {})) {
    const s = schema as z.ZodType
    out.push({
      name,
      in: "query",
      required: !s.safeParse(undefined).success,
      schema: jsonSchema(s),
    })
  }
  for (const [name, schema] of Object.entries(contract.headers?.shape ?? {})) {
    const s = schema as z.ZodType
    out.push({
      name,
      in: "header",
      required: !s.safeParse(undefined).success,
      schema: jsonSchema(s),
    })
  }
  return out
}

/**
 * The request body: a JSON schema, or for a raw upload one binary media type
 * per accepted content type (`format: binary`, so a generated client sends
 * bytes), with the size cap as `maxLength`.
 */
function requestBody(contract: NativeRouteContract): Record<string, unknown> | null {
  const body = contract.requestBody
  if (!body) return null
  if (isRawRequestBody(body)) {
    const schema = {
      type: "string",
      format: "binary",
      ...(body.maxBytes !== undefined ? { maxLength: body.maxBytes } : {}),
    }
    return {
      required: true,
      content: Object.fromEntries(body.contentType.map((t) => [t, { schema }])),
    }
  }
  return { required: true, content: { "application/json": { schema: jsonSchema(body) } } }
}

function successResponse(contract: NativeRouteContract): Record<string, unknown> {
  if (contract.events) {
    // One SSE stream: `event: <name>` lines, each with one JSON `data:` line.
    const events = Object.fromEntries(
      Object.entries(contract.events).map(([name, schema]) => [name, jsonSchema(schema)]),
    )
    return {
      description: "Server-sent events",
      content: { "text/event-stream": { schema: { type: "string" } } },
      "x-liaison-sse-events": events,
    }
  }
  // Raw bytes (a file, a page picture), one binary media type per declared range.
  const binary = contract.binaryResponse
    ? Object.fromEntries(
        contract.binaryResponse.contentType.map((t) => [
          t,
          { schema: { type: "string", format: "binary" } },
        ]),
      )
    : {}
  if (contract.response === null) {
    return contract.binaryResponse
      ? { description: "The bytes", content: binary }
      : { description: "No content" }
  }
  if (contract.bareResponse) {
    // The JSON body itself, without the {data} envelope (x-liaison-bare marks it).
    return {
      description: "Success, the bare JSON body",
      "x-liaison-bare": true,
      content: { "application/json": { schema: jsonSchema(contract.response) }, ...binary },
    }
  }
  const properties: Record<string, unknown> = { data: jsonSchema(contract.response) }
  if (contract.meta) properties.meta = jsonSchema(contract.meta)
  return {
    description: "Success",
    content: {
      "application/json": { schema: { type: "object", properties, required: ["data"] } },
      ...binary,
    },
  }
}

/** The error envelope; with `codes`, a status whose `error.code` is one of them. */
function errorEnvelopeSchema(codes?: readonly string[]): Record<string, unknown> {
  const code: Record<string, unknown> = codes
    ? { type: "string", enum: [...codes] }
    : { type: "string" }
  return {
    type: "object",
    properties: {
      error: {
        type: "object",
        properties: {
          message: { type: "string" },
          code,
          // The published extra fields (`minimum` of a 426, `workspaceDeletion` of a
          // SOLE_MEMBER 409): lib/native-contract.ts, nativeErrorFieldsSchema.
          ...(jsonSchema(nativeErrorFieldsSchema).properties as Record<string, unknown>),
        },
        required: codes ? ["message", "code"] : ["message"],
      },
    },
    required: ["error"],
  }
}

function operation(contract: NativeRouteContract): Record<string, unknown> {
  const response = successResponse(contract)
  const responses: Record<string, unknown> = { default: { $ref: "#/components/responses/Error" } }
  for (const status of declaredStatuses(contract)) responses[String(status)] = response
  for (const [status, schema] of Object.entries(contract.errorBodies ?? {})) {
    // A refusal outside the error envelope: its own body (x-liaison-error-body marks it).
    responses[status] = {
      description: "Refusal body (not the error envelope)",
      "x-liaison-error-body": true,
      content: { "application/json": { schema: jsonSchema(schema) } },
    }
  }
  for (const [status, codes] of Object.entries(contract.errors ?? {})) {
    if (contract.errorBodies?.[Number(status)]) continue
    responses[status] = {
      description: `Error envelope, error.code one of: ${codes.join(", ")}`,
      content: {
        "application/json": {
          schema: errorEnvelopeSchema(codes),
        },
      },
    }
  }
  const params = parameters(contract)
  const body = requestBody(contract)
  return {
    operationId: contract.operationId,
    summary: contract.summary,
    security:
      contract.auth === "bearer"
        ? [{ bearer: [] }]
        : contract.auth === "receipt"
          ? [{ receipt: [] }]
          : [],
    ...(params.length > 0 ? { parameters: params } : {}),
    ...(body ? { requestBody: body } : {}),
    responses,
  }
}

/**
 * The realtime socket's frames (packages/shared/src/realtime/ws-frames.ts), as
 * components marked `x-liaison-ws` with their direction, plus the close codes.
 */
function wsComponents(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [name, { direction, schema }] of Object.entries(WS_CONTRACT_SCHEMAS)) {
    out[name] = { ...jsonSchema(schema), "x-liaison-ws": direction }
  }
  out.WsCloseCode = {
    type: "integer",
    enum: Object.values(WS_CLOSE),
    "x-liaison-ws": "close-codes",
    "x-liaison-ws-names": WS_CLOSE,
  }
  return out
}

/**
 * The push payloads the native apps receive (registerNativeMessage), as
 * components marked `x-liaison-push` with their transport.
 */
function messageComponents(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const { name, transport, description, schema } of nativeMessageSchemas()) {
    out[name] = { ...jsonSchema(schema), description, "x-liaison-push": transport }
  }
  return out
}

/** Recursively sorts object keys; arrays keep their order. */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
  )
}

/** The OpenAPI 3.1 document, as the exact text written to disk. */
export function renderNativeContract(
  list: Pick<RouteList, "title" | "version">,
  contracts: NativeRouteContract[],
): string {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const contract of contracts) {
    const p = openApiPath(contract.path)
    paths[p] ??= {}
    paths[p][contract.method.toLowerCase()] = operation(contract)
  }
  const doc = {
    openapi: "3.1.0",
    info: {
      title: list.title,
      version: list.version,
      description:
        "Generated by scripts/native-contract.ts from apps/native/contract/routes.json. Do not edit by hand.",
    },
    paths,
    components: {
      schemas: { ...wsComponents(), ...messageComponents() },
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        // The receipt-only device credential (`lnr_...`) push registration answers.
        receipt: { type: "http", scheme: "bearer", bearerFormat: "lnr_ receipt credential" },
      },
      responses: {
        Error: {
          description: "Error envelope",
          content: {
            "application/json": {
              schema: errorEnvelopeSchema(),
            },
          },
        },
      },
    },
  }
  return `${JSON.stringify(sortKeys(doc), null, 2)}\n`
}

/** Null when `onDisk` is current, else the reason it is not. */
export function contractDrift(rendered: string, onDisk: string | null): string | null {
  if (onDisk === null) return "apps/native/contract/openapi.json is missing"
  if (onDisk === rendered) return null
  const a = onDisk.split("\n")
  const b = rendered.split("\n")
  const line = a.findIndex((l, i) => l !== b[i])
  const at = line === -1 ? Math.min(a.length, b.length) : line
  return `apps/native/contract/openapi.json is stale (first difference at line ${at + 1}: ${JSON.stringify(b[at] ?? "")})`
}

async function main(argv: string[]): Promise<number> {
  const check = argv.includes("--check")
  const outIdx = argv.indexOf("--out")
  const out = outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1] : OPENAPI_FILE
  const list = readRouteList()
  const rendered = renderNativeContract(list, await loadContracts(list))
  if (check) {
    const drift = contractDrift(rendered, existsSync(out) ? readFileSync(out, "utf8") : null)
    if (drift) {
      console.error(
        `native:contract: ${drift}. Run \`bun run native:contract\` and commit the result.`,
      )
      return 1
    }
    console.log(`native:contract: ${list.routes.length} routes, openapi.json is current`)
    return 0
  }
  writeFileSync(out, rendered)
  console.log(`native:contract: wrote ${list.routes.length} routes to ${out}`)
  return 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
