// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for dictation (routes.ts): whether the mic control
// shows, a recording transcribed, a multi-segment recording cleaned up, and the
// composer's magic wand (proofread).
// The shapes are the shared ones the web reads (@liaison/shared assist.ts).
// A dictation refusal (transcribe, clean-dictation, and the rate limit of every
// route here) is `{ error: { code, message } }` with a dictation error code
// (dictationErrorCodeSchema), its message in the person's language. A proofread
// refusal is `{ error: { message, code? } }`, its code a demo spend code.
import {
  assistCapabilitiesSchema,
  cleanDictationRequestSchema,
  cleanDictationResponseSchema,
  proofreadRequestSchema,
  proofreadResponseSchema,
  transcribeResponseSchema,
} from "@liaison/shared"
import { registerNativeRoute } from "~/lib/native-contract"

registerNativeRoute({
  method: "GET",
  path: "/api/assist/capabilities",
  operationId: "getAssistCapabilities",
  summary:
    "Whether dictation is available (the mic control renders) and the caller's clean-up default.",
  auth: "bearer",
  response: assistCapabilitiesSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/assist/transcribe",
  operationId: "transcribeAudio",
  summary:
    "Transcribe one recording: the body is the audio itself (Content-Type audio/webm, audio/ogg, audio/mp4, audio/aac, audio/mpeg or audio/wav), `?clean=true|false` (default: the caller's setting), `?language` (ISO 639-1). 429 rate_limited carries Retry-After.",
  auth: "bearer",
  response: transcribeResponseSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/assist/clean-dictation",
  operationId: "cleanDictation",
  summary:
    "Clean up the joined raw text of a multi-segment recording; a clean-up failure answers 200 with the text untouched and `cleanError`.",
  auth: "bearer",
  requestBody: cleanDictationRequestSchema,
  response: cleanDictationResponseSchema,
})

registerNativeRoute({
  method: "POST",
  path: "/api/assist/proofread",
  operationId: "proofreadText",
  summary:
    "Correct spelling and grammar of a draft (the composer's magic wand), keeping its format (`text` or `html`) and the caller's proofreading instruction; empty text comes back untouched. A refusal is `{ error: { message, code? } }`: 400 (bad request or no model), 402 (the org has no credit), 403, 429 or 503 (a demo visitor's spend limits, code `demo_*`), 500; 429 `rate_limited` (too many proofreads in 10 minutes) carries Retry-After.",
  auth: "bearer",
  requestBody: proofreadRequestSchema,
  response: proofreadResponseSchema,
})
