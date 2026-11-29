// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for dictation (routes.ts): whether the mic control
// shows, a recording transcribed, and a multi-segment recording cleaned up.
// The shapes are the shared ones the web reads (@liaison/shared assist.ts).
// A refusal is `{ error: { code, message } }` with a dictation error code
// (dictationErrorCodeSchema), its message in the person's language.
import {
  assistCapabilitiesSchema,
  cleanDictationRequestSchema,
  cleanDictationResponseSchema,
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
