// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Host-side credentials for `ctx.fetch` (secret-free.ts has the contract).
//
//   auth: {
//     connection: "<name>",          // a connection the manifest declares
//     identifier?: "<account>",      // which account (as for connections_getToken)
//     account?: "<account id>",      // oauth2: exactly this account (an id ctx.accounts.list gave)
//     scheme: "header:<Name>" | "bearer" | "basic" | "query:<param>",
//     fields?: [...],                // a credentials connection: the field(s) to send
//     exchange?: {                   // bearer or header:<Name>: a token the host exchanges
//       url, method?, fields: [keyField, secretField],
//       tokenField?: "accessToken", expiresInField?: "expiresIn",
//       grant?: "refresh_token",     // fields: [clientIdField, clientSecretField, refreshTokenField]
//     },
//     grant?: "client_credentials",  // oauth2 + bearer: an app token from the connection's
//                                    // own OAuth client, not an account's token
//   }
//   configSecrets: { "<placeholder>": "<config key>" }   // placed where the manifest's
//                                                       // `secrets.<key>` says
//
// An oauth2 connection's value is its access token (the same lookup as
// connections_getToken); a credentials connection's values are its stored
// fields (connections_getCredentials' lookup). The credential goes only to a
// host of that connection's own `allowedDomains` (every redirect hop is held to
// them too), replaces any header of the same name the app set, and every value
// injected is redacted from what comes back, in case the upstream echoes it.
//
// `query:<param>` writes the value as that query parameter of the URL that goes
// out (the app's own URL never carries it, and every message back is redacted).
//
// A bearer `grant: "client_credentials"` (an oauth2 connection) posts the
// connection's OAuth client id and secret (the client its OAuth flow uses: the
// org's own, else the instance's) to the connection's `tokenUrl` with
// `grant_type=client_credentials` (RFC 6749 4.4), host-side, and sends the app
// token it answers (`access_token`, cached until 60 s before `expires_in`, or an
// hour when the provider gives none, dropped on a 401). For calls a provider
// makes as the app itself, not as a connected account (Meta's app-level
// subscriptions).
//
// A bearer `exchange` posts Basic(keyField:secretField) to the provider's token
// URL host-side, caches the bearer until 60 s before its declared expiry, and
// drops it when the provider answers 401, so the app's own retry re-exchanges.
// A failed exchange answers the app with the token endpoint's own status and
// body (no token in it), which is what the app saw when it exchanged itself.
//
// An exchange with `grant: "refresh_token"` (RFC 6749 6) instead posts the form
// `grant_type=refresh_token&refresh_token&client_id&client_secret` (client
// authentication in the body, RFC 6749 2.3.1) from three credentials fields, for
// a provider whose long-lived credential is a refresh token the person pasted
// (an app they authorized themselves). Its answer's `access_token` and
// `expires_in` are read unless tokenField/expiresInField say otherwise.
//
// An exchanged token goes out as `Authorization: Bearer <token>` (`"bearer"`) or
// as the whole value of a named header (`"header:<Name>"`), for a provider that
// takes it in a header of its own.

import { createHmac, randomBytes } from "node:crypto"
import {
  parseSecretPlacementTarget,
  SECRET_FORBIDDEN_HEADERS,
  type SecretPlacementTarget,
} from "@liaison/app-sdk"
import { customAppNameKey } from "~/modules/apps/custom-app-name"
import { connectionOfSecretKey, typedError } from "~/modules/apps/sandbox/bridge/secret-free"
import type { AppManifestForBridge } from "~/modules/apps/sandbox/bridge/shared"
import { matchesDomain } from "~/modules/apps/sandbox/bridge/shared"

export interface FetchAuthExchange {
  url: string
  method?: string
  /** [key, secret]; with `grant: "refresh_token"`, [clientId, clientSecret, refreshToken]. */
  fields: [string, string] | [string, string, string]
  tokenField?: string
  expiresInField?: string
  /** RFC 6749 refresh-token grant from three credentials fields, instead of Basic(key:secret). */
  grant?: "refresh_token"
}

export interface FetchAuth {
  connection: string
  identifier?: string
  /** oauth2: exactly this connected account (an id from `ctx.accounts.list`). */
  account?: string
  scheme: string
  fields?: string[]
  exchange?: FetchAuthExchange
  /** oauth2 + bearer: an app token of the connection's OAuth client (client credentials grant). */
  grant?: "client_credentials"
}

export interface FetchAuthDeps {
  manifest: AppManifestForBridge
  orgId: string
  userId: string
  appName: string
  /** The connection's access token and the account it belongs to (connections_getToken's lookup). */
  readToken: (
    connection: string,
    identifier?: string,
    /** Exactly this account; refused unless it is one `ctx.accounts.list` shows the run. */
    account?: string,
  ) => Promise<{ token: string; identifier: string }>
  /** The connection's stored fields (connections_getCredentials' lookup). */
  readCredentials: (connection: string, identifier?: string) => Promise<Record<string, unknown>>
  /** A declared config secret, decrypted (config_get's lookup); null when unset. */
  readConfigSecret: (key: string) => Promise<string | null>
  /** The OAuth client of an oauth2 connection (its flow's: org, else instance); null when none. */
  readOAuthClient?: (
    connection: string,
  ) => Promise<{ clientId: string; clientSecret: string } | null>
  /** This bridge's own fetch, for the token exchange (returns its JSON answer). */
  send: (url: string, optsJson: string) => Promise<string>
}

export interface FetchResult {
  status: number
  headers: Record<string, string>
  body: string
}

const HEADER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/
const QUERY_PARAM_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/
/** An app token whose provider gives no lifetime is kept this long. */
const GRANT_DEFAULT_TTL_MS = 3_600_000
/** Headers no credential may be placed in: they frame the request, or a provider may log them. */
const FORBIDDEN_HEADERS = SECRET_FORBIDDEN_HEADERS
const IDENT_RE = /^[A-Za-z0-9_.:-]{1,128}$/
const PLACEHOLDER_RE = /^[A-Za-z0-9_{}:.-]{12,128}$/
const TOKEN_SKEW_MS = 60_000
/** A value shorter than this is never redacted (it would mangle unrelated text). */
const MIN_REDACT_LENGTH = 6

const ACCOUNT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function invalid(message: string): Error {
  return typedError(400, "invalid_fetch_auth", `ctx.fetch auth: ${message}`)
}

function ident(value: unknown, what: string): string {
  if (typeof value !== "string" || !IDENT_RE.test(value)) throw invalid(`${what} must be a name`)
  return value
}

/** Validate `opts.auth` as the app sent it; null when absent. */
export function parseFetchAuth(raw: unknown): FetchAuth | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== "object" || Array.isArray(raw)) throw invalid("must be an object")
  const r = raw as Record<string, unknown>
  const connection = ident(r.connection, "connection")
  const scheme = r.scheme
  if (typeof scheme !== "string") throw invalid("scheme is required")
  if (
    scheme !== "bearer" &&
    scheme !== "basic" &&
    !scheme.startsWith("header:") &&
    !scheme.startsWith("query:")
  ) {
    throw invalid(`unknown scheme "${scheme}"`)
  }
  if (scheme.startsWith("query:") && !QUERY_PARAM_RE.test(scheme.slice("query:".length))) {
    throw invalid(`query parameter "${scheme.slice("query:".length)}" is not a parameter name`)
  }
  if (scheme.startsWith("header:")) {
    const name = scheme.slice("header:".length)
    if (!HEADER_NAME_RE.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) {
      throw invalid(`header "${name}" may not carry a credential`)
    }
  }
  const out: FetchAuth = { connection, scheme }
  if (r.identifier !== undefined && r.identifier !== null) {
    if (typeof r.identifier !== "string" || r.identifier.length > 512) {
      throw invalid("identifier must be a string")
    }
    out.identifier = r.identifier
  }
  if (r.account !== undefined && r.account !== null) {
    if (typeof r.account !== "string" || !ACCOUNT_ID_RE.test(r.account)) {
      throw invalid("account must be a connected account id")
    }
    out.account = r.account.toLowerCase()
  }
  if (r.fields !== undefined) {
    if (!Array.isArray(r.fields) || r.fields.length === 0 || r.fields.length > 2) {
      throw invalid("fields must name one or two credential fields")
    }
    out.fields = r.fields.map((f) => ident(f, "field"))
  }
  if (r.grant !== undefined) {
    if (r.grant !== "client_credentials") throw invalid(`unknown grant "${String(r.grant)}"`)
    if (scheme !== "bearer") throw invalid("grant is for the bearer scheme")
    if (r.exchange !== undefined || r.fields !== undefined || out.identifier || out.account) {
      throw invalid("a client credentials grant names only the connection")
    }
    out.grant = "client_credentials"
  }
  if (r.exchange !== undefined) {
    if (scheme !== "bearer" && !scheme.startsWith("header:")) {
      throw invalid("exchange is for the bearer or header:<Name> scheme")
    }
    const e = r.exchange as Record<string, unknown> | null
    if (!e || typeof e !== "object") throw invalid("exchange must be an object")
    if (typeof e.url !== "string") throw invalid("exchange.url is required")
    if (e.grant !== undefined && e.grant !== "refresh_token") {
      throw invalid(`unknown exchange.grant "${String(e.grant)}"`)
    }
    const refresh = e.grant === "refresh_token"
    const method = e.method === undefined ? "POST" : String(e.method).toUpperCase()
    if (method !== "POST" && method !== "GET") throw invalid("exchange.method must be POST or GET")
    if (refresh) {
      if (method !== "POST") throw invalid("a refresh_token exchange is a POST")
      if (!Array.isArray(e.fields) || e.fields.length !== 3) {
        throw invalid(
          "a refresh_token exchange names the client id, client secret and refresh token fields",
        )
      }
    } else if (!Array.isArray(e.fields) || e.fields.length !== 2) {
      throw invalid("exchange.fields must name the key and secret fields")
    }
    const fields = e.fields.map((f: unknown) => ident(f, "field"))
    out.exchange = {
      url: e.url,
      method,
      fields: refresh ? [fields[0]!, fields[1]!, fields[2]!] : [fields[0]!, fields[1]!],
      tokenField:
        e.tokenField === undefined
          ? refresh
            ? "access_token"
            : "accessToken"
          : ident(e.tokenField, "tokenField"),
      expiresInField:
        e.expiresInField === undefined
          ? refresh
            ? "expires_in"
            : "expiresIn"
          : ident(e.expiresInField, "expiresInField"),
      ...(refresh ? { grant: "refresh_token" as const } : {}),
    }
  }
  return out
}

/** Validate `opts.configSecrets` ({placeholder: configKey}); null when absent. */
export function parseConfigSecrets(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw typedError(400, "invalid_fetch_auth", "ctx.fetch configSecrets: must be an object")
  }
  const out: Record<string, string> = {}
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length === 0 || entries.length > 8) {
    throw typedError(400, "invalid_fetch_auth", "ctx.fetch configSecrets: one to eight entries")
  }
  for (const [placeholder, key] of entries) {
    if (!PLACEHOLDER_RE.test(placeholder)) {
      throw typedError(
        400,
        "invalid_fetch_auth",
        "ctx.fetch configSecrets: a placeholder is 12 to 128 characters of [A-Za-z0-9_{}:.-]",
      )
    }
    out[placeholder] = ident(key, "config key")
  }
  return out
}

function connectionDeclaration(manifest: AppManifestForBridge, name: string) {
  const declaration = manifest.connections?.[name]
  if (!declaration) {
    throw typedError(400, "invalid_fetch_auth", `Connection "${name}" not declared in app manifest`)
  }
  return declaration
}

/**
 * Whether `url` is a host of `connection`. A connection that declares no
 * domains takes any host the app may reach, except for a custom app, whose
 * credentials go only to hosts its connection names.
 */
export function matchesConnectionHost(
  manifest: AppManifestForBridge,
  connection: string,
  url: string | URL,
): boolean {
  const declaration = manifest.connections?.[connection]
  const domains = declaration?.allowedDomains ?? []
  // Hosts declared but none granted (egress-grants.ts): the credential goes nowhere.
  if (declaration?.noGrantedHost) return false
  if (domains.length === 0) return customAppNameKey(manifest.name) === null
  return matchesDomain(url, domains)
}

/** The credential may only go to its own connection's hosts. */
export function assertConnectionHost(
  manifest: AppManifestForBridge,
  connection: string,
  url: string,
): void {
  connectionDeclaration(manifest, connection)
  if (!matchesConnectionHost(manifest, connection, url)) {
    let host = url
    try {
      host = new URL(url).hostname
    } catch {
      /* keep the raw url */
    }
    throw typedError(
      403,
      "credential_host_not_allowed",
      `ctx.fetch auth: ${host} is not a host of connection "${connection}"`,
    )
  }
}

/**
 * The one host an oauth2 account's token may go to, when the account names a
 * host of its own: an account whose identifier is itself one of the
 * connection's hosts (a shop domain under a wildcard such as `*.myshopify.com`)
 * is bound to that host, so one account's token never reaches another
 * account's host under the same wildcard. `null` for an account that names no
 * host (the connection's domains then bound it, as before).
 */
export function accountBoundHost(
  manifest: AppManifestForBridge,
  connection: string,
  identifier: string | undefined,
): string | null {
  if (!identifier || !/^[a-z0-9.-]+$/i.test(identifier) || !identifier.includes(".")) return null
  const host = identifier.toLowerCase()
  return matchesConnectionHost(manifest, connection, `https://${host}/`) &&
    (manifest.connections?.[connection]?.allowedDomains ?? []).length > 0
    ? host
    : null
}

function assertAccountHost(boundHost: string | null, connection: string, url: string): void {
  if (!boundHost) return
  let host = ""
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    /* an unparsable url names no host: refused below */
  }
  if (host !== boundHost) {
    throw typedError(
      403,
      "credential_host_not_allowed",
      `ctx.fetch auth: ${host || url} is not the host of this "${connection}" account`,
    )
  }
}

function fieldValue(
  creds: Record<string, unknown>,
  connection: string,
  field: string,
  declared: Set<string>,
): string {
  if (!declared.has(field)) {
    throw invalid(`"${field}" is not a declared field of connection "${connection}"`)
  }
  const v = creds[field]
  if (typeof v === "number" && Number.isFinite(v)) return String(v)
  if (typeof v !== "string" || v.length === 0) {
    throw typedError(
      409,
      "credential_missing",
      `Connection "${connection}" has no ${field} stored. Reconnect it in Settings.`,
    )
  }
  return v
}

// -- Token exchange cache (per process; a bearer never leaves it) -------------

interface CachedBearer {
  token: string
  expiresAtMs: number
}
const bearerCache = new Map<string, CachedBearer>()
const bearerInflight = new Map<string, Promise<CachedBearer | FetchResult>>()
/** Account slot -> the full cache key (with its credential fingerprint) last cached there. */
const bearerSlots = new Map<string, string>()
/** Grant cache key -> the client secret its cached app token was granted for. */
const grantSecrets = new Map<string, string>()
/** Per-process key for the credential fingerprint, so the cache holds no plain digest of a secret. */
const FINGERPRINT_KEY = randomBytes(32)

export const FetchAuthTestAccess = {
  reset(): void {
    bearerCache.clear()
    bearerInflight.clear()
    bearerSlots.clear()
    grantSecrets.clear()
  },
  cachedCount(): number {
    return bearerCache.size
  },
}

/** The account slot of an exchange: who, which connection account, which token endpoint. */
function exchangeSlot(deps: FetchAuthDeps, auth: FetchAuth, exchange: FetchAuthExchange): string {
  return [
    deps.orgId,
    deps.appName,
    deps.userId,
    auth.connection,
    auth.identifier ?? "",
    exchange.url,
    exchange.fields.join(","),
  ].join("\u0000")
}

/** The refresh-token grant (RFC 6749 6): the stored client and refresh token, form-posted. */
async function sendRefreshGrant(
  deps: FetchAuthDeps,
  auth: FetchAuth,
  exchange: FetchAuthExchange,
  declared: Set<string>,
  timeoutMs: number | undefined,
): Promise<FetchResult> {
  assertConnectionHost(deps.manifest, auth.connection, exchange.url)
  const creds = await deps.readCredentials(auth.connection, auth.identifier)
  const [clientId, clientSecret, refreshToken] = exchange.fields.map((f) =>
    fieldValue(creds, auth.connection, f, declared),
  )
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken!,
    client_id: clientId!,
    client_secret: clientSecret!,
  }).toString()
  const answer = JSON.parse(
    await deps.send(
      exchange.url,
      JSON.stringify({
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          Accept: "application/json",
        },
        body: form,
        ...(timeoutMs ? { timeoutMs } : {}),
      }),
    ),
  ) as FetchResult
  if (answer.status < 400) return answer
  const secrets = [clientSecret!, refreshToken!].flatMap((s) => [s, encodeURIComponent(s)])
  return { ...answer, body: redactSecrets(answer.body, secrets) }
}

async function runExchange(
  deps: FetchAuthDeps,
  auth: FetchAuth,
  exchange: FetchAuthExchange,
  declared: Set<string>,
  timeoutMs: number | undefined,
): Promise<CachedBearer | FetchResult> {
  const answer =
    exchange.grant === "refresh_token"
      ? await sendRefreshGrant(deps, auth, exchange, declared, timeoutMs)
      : (JSON.parse(
          await deps.send(
            exchange.url,
            JSON.stringify({
              method: exchange.method ?? "POST",
              headers: { "Content-Type": "application/json" },
              auth: {
                connection: auth.connection,
                ...(auth.identifier !== undefined ? { identifier: auth.identifier } : {}),
                scheme: "basic",
                fields: exchange.fields,
              },
              ...(timeoutMs ? { timeoutMs } : {}),
            }),
          ),
        ) as FetchResult)
  if (answer.status >= 400) return answer
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(answer.body) as Record<string, unknown>
  } catch {
    throw typedError(502, "auth_exchange_invalid", "token endpoint answered with no JSON")
  }
  const token = parsed[exchange.tokenField ?? "accessToken"]
  const expiresIn = parsed[exchange.expiresInField ?? "expiresIn"]
  if (typeof token !== "string" || token.length === 0 || typeof expiresIn !== "number") {
    throw typedError(
      502,
      "auth_exchange_invalid",
      "token endpoint answered with no token or expiry",
    )
  }
  return { token, expiresAtMs: Date.now() + Math.max(expiresIn * 1000 - TOKEN_SKEW_MS, 0) }
}

/**
 * The cache key: the account slot plus a keyed fingerprint of the stored
 * credential pair the exchange sends. Reconnecting the account with other keys
 * (or rotating them) changes the fingerprint, so the old account's bearer is
 * never answered for the new credentials; the slot's previous entry is dropped.
 */
async function exchangeKey(
  deps: FetchAuthDeps,
  auth: FetchAuth,
  exchange: FetchAuthExchange,
  declared: Set<string>,
): Promise<string> {
  const creds = await deps.readCredentials(auth.connection, auth.identifier)
  const values = exchange.fields.map((f) => fieldValue(creds, auth.connection, f, declared))
  const fingerprint = createHmac("sha256", FINGERPRINT_KEY)
    .update(values.map((v) => `${v.length}:${v}`).join("\u0000"), "utf8")
    .digest("hex")
  const slot = exchangeSlot(deps, auth, exchange)
  const key = `${slot}\u0000${fingerprint}`
  const previous = bearerSlots.get(slot)
  if (previous !== undefined && previous !== key) bearerCache.delete(previous)
  bearerSlots.set(slot, key)
  return key
}

async function exchangedBearer(
  deps: FetchAuthDeps,
  auth: FetchAuth,
  exchange: FetchAuthExchange,
  declared: Set<string>,
  timeoutMs: number | undefined,
): Promise<{ key: string; bearer: CachedBearer } | { failed: FetchResult }> {
  const key = await exchangeKey(deps, auth, exchange, declared)
  const cached = bearerCache.get(key)
  if (cached && Date.now() < cached.expiresAtMs) return { key, bearer: cached }
  let inflight = bearerInflight.get(key)
  if (!inflight) {
    inflight = runExchange(deps, auth, exchange, declared, timeoutMs).finally(() => {
      bearerInflight.delete(key)
    })
    bearerInflight.set(key, inflight)
  }
  const out = await inflight
  if ("token" in out) {
    bearerCache.set(key, out)
    return { key, bearer: out }
  }
  return { failed: out }
}

/**
 * The app token of `connection`'s OAuth client (client credentials grant), cached per org,
 * app, connection, token URL and client (a keyed fingerprint of its id and secret, so a
 * rotated or replaced client never reuses the old one's token).
 */
async function grantedBearer(
  deps: FetchAuthDeps,
  connection: string,
  tokenUrl: string | undefined,
  timeoutMs: number | undefined,
): Promise<{ key: string; bearer: CachedBearer } | { failed: FetchResult }> {
  if (!tokenUrl) throw invalid(`connection "${connection}" declares no tokenUrl`)
  assertConnectionHost(deps.manifest, connection, tokenUrl)
  const client = deps.readOAuthClient ? await deps.readOAuthClient(connection) : null
  if (!client) {
    throw typedError(
      409,
      "credential_missing",
      `Connection "${connection}" has no OAuth client configured. Set its client id and secret in Settings.`,
    )
  }
  // One slot per org, app, connection, token URL and client id. A token is kept with the
  // client secret it was granted for (in this process only), so a rotated secret never
  // reuses the old one's token.
  const slot = [deps.orgId, deps.appName, connection, tokenUrl, "client_credentials"].join("\u0000")
  const key = `${slot}\u0000${client.clientId}`
  const previous = bearerSlots.get(slot)
  if (previous !== undefined && previous !== key) bearerCache.delete(previous)
  bearerSlots.set(slot, key)
  if (grantSecrets.get(key) !== client.clientSecret) {
    bearerCache.delete(key)
    grantSecrets.set(key, client.clientSecret)
  }
  const cached = bearerCache.get(key)
  if (cached && Date.now() < cached.expiresAtMs) return { key, bearer: cached }
  let inflight = bearerInflight.get(key)
  if (!inflight) {
    inflight = (async (): Promise<CachedBearer | FetchResult> => {
      const form = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: client.clientId,
        client_secret: client.clientSecret,
      }).toString()
      const answer = JSON.parse(
        await deps.send(
          tokenUrl,
          JSON.stringify({
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: form,
            ...(timeoutMs ? { timeoutMs } : {}),
          }),
        ),
      ) as FetchResult
      const secrets = [client.clientSecret, encodeURIComponent(client.clientSecret)]
      if (answer.status >= 400) return { ...answer, body: redactSecrets(answer.body, secrets) }
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(answer.body) as Record<string, unknown>
      } catch {
        throw typedError(502, "auth_exchange_invalid", "token endpoint answered with no JSON")
      }
      const token = parsed.access_token
      if (typeof token !== "string" || token.length === 0) {
        throw typedError(502, "auth_exchange_invalid", "token endpoint answered with no token")
      }
      const expiresIn = parsed.expires_in
      const ttl =
        typeof expiresIn === "number" && expiresIn > 0
          ? Math.max(expiresIn * 1000 - TOKEN_SKEW_MS, 0)
          : GRANT_DEFAULT_TTL_MS
      return { token, expiresAtMs: Date.now() + ttl }
    })().finally(() => {
      bearerInflight.delete(key)
    })
    bearerInflight.set(key, inflight)
  }
  const out = await inflight
  if ("token" in out) {
    bearerCache.set(key, out)
    return { key, bearer: out }
  }
  return { failed: out }
}

export interface InjectedAuth {
  /** Every value written into the request, for redaction. */
  secrets: string[]
  /** `query:` scheme: the URL to send, carrying the credential (the app's own URL never does). */
  url?: string
  /** Set when a cached bearer was used: a 401 answer drops it. */
  bearerKey?: string
  /** The token exchange failed: answer the app with this instead of fetching. */
  failed?: FetchResult
  /** The one host the injected credential may reach (an account bound to its own host). */
  boundHost?: string
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === name.toLowerCase()) delete headers[k]
  }
  headers[name] = value
}

/**
 * Add `auth`'s credential to `headers` (mutated). Call after the allowlist
 * check: this adds the connection-host check on top.
 */
export async function injectFetchAuth(
  url: string,
  headers: Record<string, string>,
  auth: FetchAuth,
  deps: FetchAuthDeps,
  timeoutMs?: number,
): Promise<InjectedAuth> {
  assertConnectionHost(deps.manifest, auth.connection, url)
  const declaration = connectionDeclaration(deps.manifest, auth.connection)
  const isCredentials = declaration.type === "credentials"
  if (auth.account && isCredentials) {
    throw invalid("account names an oauth2 account; a credentials connection uses identifier")
  }
  const declared = new Set((declaration.credentialFields ?? []).map((f) => f.name))

  if (auth.grant) {
    if (isCredentials) throw invalid("a client credentials grant needs an oauth2 connection")
    const got = await grantedBearer(deps, auth.connection, declaration.tokenUrl, timeoutMs)
    if ("failed" in got) return { secrets: [], failed: got.failed }
    setHeader(headers, "Authorization", `Bearer ${got.bearer.token}`)
    return { secrets: [got.bearer.token], bearerKey: got.key }
  }

  if (auth.exchange) {
    if (!isCredentials) throw invalid("a bearer exchange needs a credentials connection")
    const got = await exchangedBearer(deps, auth, auth.exchange, declared, timeoutMs)
    if ("failed" in got) return { secrets: [], failed: got.failed }
    if (auth.scheme === "bearer") {
      setHeader(headers, "Authorization", `Bearer ${got.bearer.token}`)
    } else {
      setHeader(headers, auth.scheme.slice("header:".length), got.bearer.token)
    }
    return { secrets: [got.bearer.token], bearerKey: got.key }
  }

  if (auth.scheme === "basic") {
    if (!isCredentials || auth.fields?.length !== 2) {
      throw invalid("basic needs a credentials connection and its two fields [user, password]")
    }
    const creds = await deps.readCredentials(auth.connection, auth.identifier)
    const user = fieldValue(creds, auth.connection, auth.fields[0]!, declared)
    const pass = fieldValue(creds, auth.connection, auth.fields[1]!, declared)
    const encoded = Buffer.from(`${user}:${pass}`, "utf8").toString("base64")
    setHeader(headers, "Authorization", `Basic ${encoded}`)
    return { secrets: [user, pass, encoded] }
  }

  let value: string
  let boundHost: string | null = null
  if (isCredentials) {
    if (auth.fields?.length !== 1) {
      throw invalid("a credentials connection names the one field to send")
    }
    const creds = await deps.readCredentials(auth.connection, auth.identifier)
    value = fieldValue(creds, auth.connection, auth.fields[0]!, declared)
  } else {
    if (auth.fields) throw invalid("an oauth2 connection sends its token; fields do not apply")
    // A named account that is itself a host is checked before its token is read.
    assertAccountHost(
      accountBoundHost(deps.manifest, auth.connection, auth.identifier),
      auth.connection,
      url,
    )
    const account = await deps.readToken(auth.connection, auth.identifier, auth.account)
    value = account.token
    if (typeof value !== "string" || value.length === 0) {
      throw typedError(409, "credential_missing", `Connection "${auth.connection}" has no token`)
    }
    boundHost = accountBoundHost(deps.manifest, auth.connection, account.identifier)
    assertAccountHost(boundHost, auth.connection, url)
  }
  if (auth.scheme.startsWith("query:")) {
    const wire = new URL(url)
    wire.searchParams.set(auth.scheme.slice("query:".length), value)
    return {
      secrets: [value, encodeURIComponent(value)],
      url: wire.toString(),
      ...(boundHost ? { boundHost } : {}),
    }
  }
  if (auth.scheme === "bearer") {
    setHeader(headers, "Authorization", `Bearer ${value}`)
  } else {
    setHeader(headers, auth.scheme.slice("header:".length), value)
  }
  return { secrets: [value], ...(boundHost ? { boundHost } : {}) }
}

/** The bearer a 401 answered: drop it so the next call exchanges again. */
export function dropBearer(key: string | undefined): void {
  if (key) bearerCache.delete(key)
}

export const SECRET_PLACEMENT_REFUSED = "secret_placement_refused"

function placementRefused(message: string): Error {
  return typedError(403, SECRET_PLACEMENT_REFUSED, `ctx.fetch configSecrets: ${message}`)
}

function countIn(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** How often `placeholder` occurs in the URL, as sent and percent-decoded (the larger count). */
function countInUrl(url: string, placeholder: string): number {
  return Math.max(countIn(url, placeholder), countIn(safeDecode(url), placeholder))
}

/** Every string of a parsed JSON value (keys included) that contains `placeholder`, with its path. */
function jsonOccurrences(
  value: unknown,
  placeholder: string,
  path: Array<string | number> = [],
  out: Array<{ path: Array<string | number>; exact: boolean }> = [],
): Array<{ path: Array<string | number>; exact: boolean }> {
  if (typeof value === "string") {
    if (value.includes(placeholder)) out.push({ path, exact: value === placeholder })
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => {
      jsonOccurrences(v, placeholder, [...path, i], out)
    })
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.includes(placeholder)) out.push({ path: [...path, k], exact: false })
      jsonOccurrences(v, placeholder, [...path, k], out)
    }
  }
  return out
}

function samePath(a: Array<string | number>, b: Array<string | number>): boolean {
  return a.length === b.length && a.every((seg, i) => seg === b[i])
}

function setAtPath(root: unknown, path: Array<string | number>, value: string): void {
  let node = root as Record<string | number, unknown>
  for (const seg of path.slice(0, -1)) node = node[seg] as Record<string | number, unknown>
  node[path[path.length - 1]!] = value
}

export interface PlacedRequest {
  /** The URL to send (a `query:` placement writes the secret into it). */
  url: string
  headers: Record<string, string>
  body: unknown
  /** Every secret written, for redaction. */
  secrets: string[]
  /** Per placed secret, the hosts it may reach: every redirect hop is held to each. */
  hosts: string[][]
}

interface PlannedPlacement {
  placeholder: string
  key: string
  target: SecretPlacementTarget
  hosts: string[]
}

/**
 * Write each config secret `map` names ({placeholder: configKey}) into the
 * request, exactly where the manifest's `secrets` declaration says:
 *
 *   - the key is a secret a connection declares, and `secrets.<key>` exists;
 *   - the URL's host is one of the declaration's `hosts` (and of the owning
 *     connection's domains);
 *   - the placeholder is the WHOLE value of the declared header, query
 *     parameter or JSON body path (the body parses as JSON), and occurs
 *     nowhere else: not in another header, the URL, the body, or a JSON key.
 *
 * Anything else is `secret_placement_refused`, checked for every entry before
 * any secret is read, so nothing is sent. A body placement is written into the
 * parsed body and re-serialized, so an escaped copy of the placeholder
 * elsewhere can never be the one replaced.
 */
export async function placeConfigSecrets(
  req: { url: string; headers: Record<string, string>; body: unknown },
  map: Record<string, string>,
  deps: FetchAuthDeps,
): Promise<PlacedRequest> {
  if (req.body !== undefined && req.body !== null && typeof req.body !== "string") {
    throw placementRefused("needs a string body (or none)")
  }
  const rawBody = typeof req.body === "string" ? req.body : ""
  const placeholders = Object.keys(map)
  for (const a of placeholders) {
    for (const b of placeholders) {
      if (a !== b && a.includes(b)) throw placementRefused("one placeholder contains another")
    }
  }
  let parsedBody: unknown
  let bodyParsed = false
  const parseBody = (): unknown => {
    if (!bodyParsed) {
      try {
        parsedBody = JSON.parse(rawBody)
      } catch {
        throw placementRefused("a body placement needs a JSON body")
      }
      bodyParsed = true
    }
    return parsedBody
  }

  const plan: PlannedPlacement[] = []
  for (const [placeholder, key] of Object.entries(map)) {
    const owner = connectionOfSecretKey(deps.manifest.connections, key)
    if (!owner) {
      throw typedError(
        400,
        "not_a_secret_config_key",
        `config key "${key}" is not a declared secret`,
      )
    }
    const declared = deps.manifest.secrets
    const declaration = declared && Object.hasOwn(declared, key) ? (declared[key] ?? null) : null
    const target = declaration ? parseSecretPlacementTarget(declaration.in) : null
    const hosts = Array.isArray(declaration?.hosts) ? declaration.hosts : []
    if (!declaration || !target || hosts.length === 0) {
      throw placementRefused(`the manifest declares no placement for "${key}" (secrets.${key})`)
    }
    let host = req.url
    try {
      host = new URL(req.url).hostname
    } catch {
      /* keep the raw url; matchesDomain refuses it */
    }
    if (!matchesDomain(req.url, hosts)) {
      throw placementRefused(`"${key}" may not go to ${host}`)
    }
    assertConnectionHost(deps.manifest, owner.name, req.url)

    const inUrl = countInUrl(req.url, placeholder)
    const inBody = countIn(rawBody, placeholder)
    const headerHits = Object.entries(req.headers).filter(
      ([name, value]) => name.includes(placeholder) || String(value).includes(placeholder),
    )
    const where = declaration.in
    if (target.kind === "header") {
      const exact =
        headerHits.length === 1 &&
        headerHits[0]![0].toLowerCase() === target.name.toLowerCase() &&
        headerHits[0]![1] === placeholder
      if (!exact || inUrl > 0 || inBody > 0) {
        throw placementRefused(`"${key}" must be the whole value of ${where} and nowhere else`)
      }
    } else if (target.kind === "query") {
      let values: string[] = []
      try {
        values = new URL(req.url).searchParams.getAll(target.param)
      } catch {
        /* refused below */
      }
      if (
        values.length !== 1 ||
        values[0] !== placeholder ||
        inUrl !== 1 ||
        headerHits.length > 0 ||
        inBody > 0
      ) {
        throw placementRefused(`"${key}" must be the whole value of ${where} and nowhere else`)
      }
    } else {
      const hits = jsonOccurrences(parseBody(), placeholder)
      if (
        hits.length !== 1 ||
        !hits[0]!.exact ||
        !samePath(hits[0]!.path, target.path) ||
        inUrl > 0 ||
        headerHits.length > 0
      ) {
        throw placementRefused(`"${key}" must be the whole string at ${where} and nowhere else`)
      }
    }
    plan.push({ placeholder, key, target, hosts })
  }

  // Every placement checked: read and write the secrets.
  let url = req.url
  const headers = req.headers
  const secrets: string[] = []
  for (const p of plan) {
    const secret = await deps.readConfigSecret(p.key)
    if (!secret) {
      throw typedError(409, "config_secret_missing", `config secret "${p.key}" is not set`)
    }
    secrets.push(secret)
    if (p.target.kind === "header") {
      const name = Object.keys(headers).find(
        (k) => k.toLowerCase() === (p.target as { name: string }).name.toLowerCase(),
      )!
      headers[name] = secret
    } else if (p.target.kind === "query") {
      const u = new URL(url)
      u.searchParams.set(p.target.param, secret)
      url = u.toString()
    } else {
      setAtPath(parseBody(), p.target.path, secret)
    }
  }
  const body = bodyParsed ? JSON.stringify(parsedBody) : req.body
  return { url, headers, body, secrets, hosts: plan.map((p) => p.hosts) }
}

/** Replace every injected value (and its base64 form) in `text`. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  for (const s of secrets) {
    if (s.length < MIN_REDACT_LENGTH) continue
    if (out.includes(s)) out = out.split(s).join("[redacted]")
  }
  return out
}
