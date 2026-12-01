// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The files a message's TEXT names, drawn as the message's attachment chips.
//
// Two forms reach a message body:
// - a file reference by id, `[report.pdf](kernel:file:<uuid>)`, the form agents are told to
//   write;
// - a relay download link of this server, `https://<host>/api/file-relay-dl/<token>`, which
//   agents used to paste. Its token expires within minutes, so a click later opened nothing.
//
// Both become the file's normal chip under the message, and the link in the text becomes its
// label. A relay token is decoded ONLY to read the `fileId` it names: its signature, expiry and
// other claims are never trusted or used. The chip reads the file through the authorized file
// routes (`/files/:id/metadata`, the download route), so a reader who may not see the file gets
// the usual refusal, whatever the token said. A link of another host is left as it is.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
const TOKEN = "[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+"
/** A relay link, absolute (`https://host/api/...`) or relative (`/api/...`). */
const RELAY = `(?:https?://[^\\s/()<>\\[\\]"']+)?/api/file-relay-dl/${TOKEN}`
const FILE_REF = `kernel:file:${UUID}`
const TARGET = `(?:${RELAY}|${FILE_REF})`

/** `[label](target)` or `![label](target)`, the target optionally in angle brackets. */
const MD_LINK_RE = new RegExp(`!?\\[([^\\]\\n]*)\\]\\(\\s*<?(${TARGET})>?\\s*\\)`, "g")
/** `<target>` (a markdown autolink) or a bare relay link in running text. */
const BARE_RE = new RegExp(`<(${RELAY})>|(${RELAY})`, "g")

export interface MessageFileRef {
  id: string
  /** The link's text in the message, when it had one (never from the token). */
  label: string | null
}

export interface MessageFileRefs {
  /** The message text with each recognised link replaced by its label. */
  content: string
  files: MessageFileRef[]
}

/** The `fileId` claim of a relay token's payload, read without trusting it, or null. */
export function relayTokenFileId(token: string): string | null {
  const part = token.split(".")[1]
  if (!part) return null
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/")
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
    const payload: unknown = JSON.parse(atob(padded))
    if (!payload || typeof payload !== "object") return null
    const fileId = (payload as Record<string, unknown>).fileId
    return typeof fileId === "string" && UUID_RE.test(fileId) ? fileId.toLowerCase() : null
  } catch {
    return null
  }
}

/** The file a link target names, or null (another host, a broken token, not a file). */
function fileIdOfTarget(target: string, origins: ReadonlySet<string>): string | null {
  if (target.startsWith("kernel:file:")) return target.slice("kernel:file:".length).toLowerCase()
  if (/^https?:/i.test(target)) {
    let origin: string
    try {
      origin = new URL(target).origin
    } catch {
      return null
    }
    if (!origins.has(origin)) return null
  }
  const token = target.slice(target.indexOf("/api/file-relay-dl/") + "/api/file-relay-dl/".length)
  return relayTokenFileId(token)
}

/**
 * The files `content` names, and the text to show in their place. `origins` are the
 * origins this server answers on (the page's and the API's): a relay link of any other
 * origin is not this server's, so it stays an ordinary link.
 */
export function extractMessageFileRefs(
  content: string,
  origins: ReadonlySet<string>,
): MessageFileRefs {
  if (!content.includes("/api/file-relay-dl/") && !content.includes("kernel:file:")) {
    return { content, files: [] }
  }
  const files: MessageFileRef[] = []
  const seen = new Set<string>()
  const note = (id: string, label: string | null) => {
    if (seen.has(id)) return
    seen.add(id)
    files.push({ id, label })
  }
  const linked = content.replace(MD_LINK_RE, (whole, label: string, target: string) => {
    const id = fileIdOfTarget(target, origins)
    if (!id) return whole
    const text = label.trim()
    note(id, text || null)
    return text
  })
  const bare = linked.replace(BARE_RE, (whole, angled?: string, plain?: string) => {
    const target = angled ?? plain ?? ""
    const id = fileIdOfTarget(target, origins)
    if (!id) return whole
    note(id, null)
    return ""
  })
  return { content: bare, files }
}

/** The origins this server answers on, for {@link extractMessageFileRefs}. */
export function serverOrigins(apiBase: string): Set<string> {
  const origins = new Set<string>()
  if (typeof window !== "undefined") origins.add(window.location.origin)
  try {
    origins.add(
      new URL(apiBase, typeof window !== "undefined" ? window.location.href : undefined).origin,
    )
  } catch {
    /* a relative base without a page: the page's origin is the only one */
  }
  return origins
}
