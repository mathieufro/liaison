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
import { z } from "zod"
import {
  type NativeRouteContract,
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

/** Hono `:param` to OpenAPI `{param}`. */
const openApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)/g, "{$1}")

function operation(contract: NativeRouteContract): Record<string, unknown> {
  const status = String(contract.status ?? 200)
  const response =
    contract.response === null
      ? { description: "No content" }
      : {
          description: "Success",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { data: jsonSchema(contract.response) },
                required: ["data"],
              },
            },
          },
        }
  return {
    operationId: contract.operationId,
    summary: contract.summary,
    security: contract.auth === "bearer" ? [{ bearer: [] }] : [],
    ...(contract.requestBody
      ? {
          requestBody: {
            required: true,
            content: { "application/json": { schema: jsonSchema(contract.requestBody) } },
          },
        }
      : {}),
    responses: { [status]: response, default: { $ref: "#/components/responses/Error" } },
  }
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
      securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
      responses: {
        Error: {
          description: "Error envelope",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  error: {
                    type: "object",
                    properties: { message: { type: "string" }, code: { type: "string" } },
                    required: ["message"],
                  },
                },
                required: ["error"],
              },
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
