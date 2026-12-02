// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The interception point: the products world's Meta ads reads never leave the box.
//
// The sandbox fetch bridge (`ctx.fetch`) calls `maybeDemoMetaResponse` once per outbound call,
// after the other stand-ins.
//
// Gate one, the request: only a request carrying the stand-in's sentinel token
// (`fixtureConnectionOf`) is this module's business. Anything else returns null before any read.
//
// Gate two, the org, read on every box whatever its demo mode (a private box seeds the lively
// world with demo mode off): an org without the demo marker gets `fixtureRefusal("meta")`, a
// demo org of another world is refused in words, and neither request is forwarded.
//
// Past both, the stand-in answers in Graph's own shapes from the world's ad account
// (answer.ts), dated from the anchor the seed stored with the connection: reads only.
import { DemoRestrictionError, demoRestrictionMessage } from "~/modules/demo/demo-egress"
import { demoWorldOf, loadDemoOrg } from "~/modules/demo/demo-org"
import { fixtureConnectionOf, fixtureRefusal } from "~/modules/demo/fixture-credential"

export interface DemoMetaRequest {
  orgId: string
  url: string
  method: string
  /** The form body of a POST (an async insights report asks for its run this way). */
  body?: string
  /** The request's headers, credential included (injected by the host). */
  headers?: Record<string, string>
}

/**
 * The stand-in's answer to this request, or null when the request is none of its business.
 * Throws `DemoRestrictionError` for a demo org of another world.
 */
export async function maybeDemoMetaResponse(request: DemoMetaRequest): Promise<Response | null> {
  if (fixtureConnectionOf(request.url, request.headers) !== "meta") return null
  const { marker, locale } = await loadDemoOrg(request.orgId)
  if (!marker) return fixtureRefusal("meta")
  if (demoWorldOf(marker) !== "products") {
    throw new DemoRestrictionError(demoRestrictionMessage("app_fetch", locale), "app_fetch")
  }
  const { answerDemoMeta } = await import("./answer")
  return answerDemoMeta({
    orgId: request.orgId,
    url: request.url,
    method: request.method,
    ...(request.body !== undefined ? { body: request.body } : {}),
  })
}
