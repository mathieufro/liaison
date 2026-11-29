// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The request headers a cross-origin browser call may carry (app.ts cors).
//
// X-Liaison-Refresh is how a wrapped shell presents the refresh token it
// holds: its own origin is cross site to every server, so the cookie is never
// attached and a preflight that omits this header blocks the whole session
// (lib/response.ts). X-Node-Credential is how the desktop node proves which
// node it is on every node job call (nodes/credentials.ts);
// X-Liaison-Node-Protocol is the node protocol it speaks on claim (D46).
// X-Liaison-Client is a shell's self-declared version, allowed one release
// before any shell sends it (modules/client-policy).
//
// NEVER `X-Liaison-Native` (lib/response.ts NATIVE_MODE_HEADER): leaving it out
// is what keeps a cross-origin page from even sending the native marker
// (lib/cors-headers.test.ts).
export const CORS_ALLOW_HEADERS = [
  "Content-Type",
  "Authorization",
  "X-Liaison-Refresh",
  "X-Node-Credential",
  "X-Liaison-Node-Protocol",
  "X-Liaison-Client",
] as const
