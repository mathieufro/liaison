// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for the member side of Read and sign (routes.ts):
// whether signatures work on this server, and a fresh token for a document the
// signed-in member signs themselves. Answers are read off signing-state.ts
// (SigningState) and mint.ts (rotateClientActionToken).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

registerNativeRoute({
  method: "GET",
  path: "/api/client-actions/signing",
  operationId: "getClientActionSigning",
  summary:
    "Whether this server can ask for signatures, and why not (`not_offered`, `no_timestamp`, `demo`).",
  auth: "bearer",
  response: z.discriminatedUnion("available", [
    z.object({ available: z.literal(true) }),
    z.object({
      available: z.literal(false),
      reason: z.enum(["not_offered", "no_timestamp", "demo"]),
    }),
  ]),
})

registerNativeRoute({
  method: "POST",
  path: "/api/client-actions/:id/my-link",
  operationId: "getMyClientActionLink",
  summary:
    "A fresh token for a document the caller signs themselves, for the token-bound Read and sign steps. Refused for restricted sessions; 409 while an earlier signer has not answered, or once the caller answered.",
  auth: "bearer",
  errors: { 403: ["session_restricted"], 404: ["not_found"], 409: ["not_your_turn", "answered"] },
  response: z.object({ token: z.string() }),
})

// ── The token-bound steps (public-routes.ts) ────────────────────────────────
// An older protocol than the envelope: every success answers its JSON body
// bare, and the refusals carry `{error: {code}}` without a message, a page
// frame (`{state, sender, next}`) or `{state: "down"}`. Declared as such
// (bareResponse + errorBodies), not changed. The token travels in the JSON
// body, never in the path, a query or a header.

const DEAD_FRAMES = [
  "expired",
  "used",
  "revoked",
  "declined",
  "signed",
  "attempts",
  "replaced",
  "ended",
] as const

const sender = z.object({ name: z.string(), org: z.string() })

/** A page whose action is no longer open: its state, who sent it and the one next step. */
const deadFrame = z.object({
  state: z.enum(DEAD_FRAMES),
  sender,
  next: z.enum(["email_copy", "resend_link", "ask_sender"]),
})

/** Storage, the limiter or the document's app did not answer: the page says to try later. */
const down = z.object({ state: z.literal("down") })

/** A refusal: `{error: {code}}`, with the retry time, tries left or expected decision when it has one. */
const refusal = z.object({
  error: z.object({
    code: z.enum([
      "not_found",
      "rate_limited",
      "payload_too_large",
      "invalid_format",
      "invalid_body",
      "invalid_text",
      "name_not_drawable",
      "session_required",
      "wrong_code",
      "code_ended",
      "bad_proof",
      "paused",
      "DOCUMENT_NOT_SHOWN",
      "NO_MAIL_ON_DEMO",
      "send_failed",
      "not_decidable",
      "wrong_decision",
      "VERSION_CHANGED",
      "name_mismatch",
      "phrase_mismatch",
    ]),
    /** 423 `paused`, 429 `rate_limited` of a code send: when to ask again. */
    retry_at: z.string().nullable().optional(),
    /** 401 `wrong_code`: tries left on this code. */
    left: z.number().int().optional(),
    /** 400 `wrong_decision`: the decision this request asks for. */
    expected: z.string().optional(),
  }),
})

/** A call guest's link whose call has ended (never a Read and sign answer). */
const callEndedBody = deadFrame.extend({ state: z.literal("ended"), call_ended: z.literal(true) })

/** The refusals every step can answer, before it reads the action. */
const COMMON_REFUSALS = { 404: refusal, 413: refusal, 429: refusal, 503: down } as const

const tokenBody = z.object({ t: z.string().min(16).max(128) })

registerNativeRoute({
  method: "POST",
  path: "/api/public/client-actions/open",
  operationId: "openClientAction",
  summary:
    "The page of the action a token names: `open` with the document's title, summary, steps and the signer's masked address, or a closed page's frame (a signed one says where the copy stands). Records the link loaded, never an open.",
  auth: "none",
  requestBody: tokenBody,
  bareResponse: true,
  // One branch per page state, so the apps decode it as one sealed type.
  response: z.discriminatedUnion("state", [
    z.object({
      state: z.literal("open"),
      kind: z.enum(["sign", "accept", "approve", "join"]),
      sender,
      title: z.string(),
      /** A short reference (the first 8 characters of the request), for the signer to quote. */
      ref: z.string(),
      valid_until: z.iso.datetime(),
      summary: z.array(z.object({ k: z.string(), v: z.string() })),
      invited_email_masked: z.string(),
      /** The words the sender asked the signer to type, or null. */
      phrase: z.string().nullable(),
      steps: z.array(z.string()),
      /** A call guest's link only. */
      call_id: z.string().optional(),
    }),
    ...DEAD_FRAMES.filter((s) => s !== "signed" && s !== "ended").map((s) =>
      deadFrame.extend({ state: z.literal(s) }),
    ),
    deadFrame.extend({
      state: z.literal("signed"),
      /** Where the signer's copy stands. */
      copy: z.enum(["waiting_for_others", "on_its_way", "sent", "not_sent", "not_completed"]),
      copy_to: z.string(),
      /** The org's client space sign-in page, when the signed address is an open client. */
      client_space_url: z.string().nullable(),
    }),
    /** A call guest's link says so when its call has ended. */
    deadFrame.extend({ state: z.literal("ended"), call_ended: z.literal(true).optional() }),
  ]),
  errorBodies: COMMON_REFUSALS,
})

registerNativeRoute({
  method: "POST",
  path: "/api/public/client-actions/seen",
  operationId: "markClientActionSeen",
  summary:
    "The signer's own gesture on the page: marks it opened, and with `reached_end` records once that the end of the document was in view.",
  auth: "none",
  requestBody: tokenBody.extend({ reached_end: z.boolean().optional() }),
  status: 204,
  response: null,
  errorBodies: { ...COMMON_REFUSALS, 410: deadFrame },
})

registerNativeRoute({
  method: "POST",
  path: "/api/public/client-actions/document",
  operationId: "getClientActionDocument",
  summary:
    "The frozen document: `pages` (page list with hashes; marks it shown), `blocks` (its source blocks; marks it shown), `text` (text only, never marks it shown), or the bytes of the `pdf` or of one `page` picture (`n`).",
  auth: "none",
  requestBody: tokenBody.extend({
    format: z.enum(["blocks", "pdf", "pages", "page", "text"]),
    n: z.number().int().min(1).max(10_000).optional(),
  }),
  bareResponse: true,
  binaryResponse: { contentType: ["application/pdf", "image/webp"] },
  response: z.discriminatedUnion("format", [
    z.object({
      format: z.literal("pages"),
      content: z.array(
        z.object({ n: z.number().int(), sha256: z.string(), text: z.string().nullable() }),
      ),
      pages_sha256: z.string().optional(),
    }),
    z.object({ format: z.literal("blocks"), content: z.array(z.unknown()) }),
    z.object({ format: z.literal("text"), content: z.string() }),
  ]),
  errorBodies: { ...COMMON_REFUSALS, 400: refusal, 410: deadFrame },
})

registerNativeRoute({
  method: "POST",
  path: "/api/public/client-actions/code",
  operationId: "sendClientActionCode",
  summary:
    "Emails the signer a 6-digit code, once the document was shown; answers the masked address and when another may be asked.",
  auth: "none",
  requestBody: tokenBody,
  status: 202,
  bareResponse: true,
  response: z.object({ sent_to: z.string(), next_at: z.iso.datetime() }),
  errorBodies: {
    ...COMMON_REFUSALS,
    403: refusal,
    409: refusal,
    410: deadFrame,
    423: refusal,
    502: refusal,
  },
})

registerNativeRoute({
  method: "POST",
  path: "/api/public/client-actions/verify",
  operationId: "verifyClientActionCode",
  summary:
    "Checks the emailed code with the signer's typed name (and capacity); answers a one-use proof and the consent words to sign with. A staff signer's request carries their session as well.",
  auth: "bearer",
  requestBody: tokenBody.extend({
    code: z.string().max(12),
    name: z.string().max(400),
    capacity: z.string().max(400).optional(),
    lang: z.string().max(16).optional(),
  }),
  bareResponse: true,
  response: z.union([
    z.object({ proof: z.string(), words: z.string(), words_key: z.string() }),
    /** A call guest's link: admitted to the call (never a Read and sign answer). */
    z.object({
      state: z.literal("admitted"),
      call_id: z.string(),
      scheduled: z.boolean(),
      name: z.string(),
    }),
  ]),
  errorBodies: {
    ...COMMON_REFUSALS,
    400: refusal,
    401: refusal,
    410: z.union([callEndedBody, deadFrame]),
    423: refusal,
  },
})

registerNativeRoute({
  method: "POST",
  path: "/api/public/client-actions/decide",
  operationId: "decideClientAction",
  summary:
    "Signs, accepts, approves or declines, at most once (a repeat answers 409 with the decided frame). A staff signer's request carries their session as well.",
  auth: "bearer",
  requestBody: tokenBody.extend({
    proof: z.string().max(128).optional(),
    decision: z.enum(["sign", "accept", "approve", "decline"]),
    typed_name: z.string().max(400).optional(),
    typed_phrase: z.string().max(400).optional(),
    reason: z.string().max(4000).optional(),
  }),
  bareResponse: true,
  response: z.object({
    state: z.enum(["signed", "accepted", "approved", "declined"]),
    copy_to: z.string(),
    /** The org's client space sign-in page, when the address that decided is an open client. */
    client_space_url: z.string().nullable(),
  }),
  errorBodies: {
    ...COMMON_REFUSALS,
    400: refusal,
    401: refusal,
    /** Decided or closed meanwhile (its frame, or its state alone), or the document changed. */
    409: z.union([deadFrame, z.object({ state: z.enum(["open", ...DEAD_FRAMES]) }), refusal]),
    410: deadFrame,
    422: refusal,
  },
})

registerNativeRoute({
  method: "POST",
  path: "/api/public/client-actions/request",
  operationId: "requestClientActionHelp",
  summary:
    "Asks the sender for something (a new link, the copy again, not me, a question); always answers the same 202, never confirming what was asked.",
  auth: "none",
  requestBody: tokenBody.extend({
    type: z.enum(["new_link", "resend_link", "copy", "not_me", "invite_asked", "question"]),
    email: z.string().max(320).optional(),
    text: z.string().max(4000).optional(),
  }),
  status: 202,
  bareResponse: true,
  response: z.object({ accepted: z.literal(true) }),
  errorBodies: { ...COMMON_REFUSALS, 400: refusal },
})
