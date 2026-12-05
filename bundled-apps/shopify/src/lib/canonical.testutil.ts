// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Test helper: the neutral answer to the canonical-variant probe every draft order with catalog
// lines sends (`CanonicalLineFacts`, ../canonical.ts). Harnesses whose tests are about something
// else answer it with this (each variant of an ACTIVE product, no SKU: never flagged) and keep it
// out of their scripted response queue. The canonical guard has its own tests.

/** The response body for a canonical facts probe, or null when `body` is another request. */
export function neutralCanonicalFactsReply(body: string | undefined): string | null {
  if (!body?.includes("CanonicalLineFacts")) return null
  const parsed = JSON.parse(body) as { variables?: { ids?: string[] } }
  const nodes = (parsed.variables?.ids ?? []).map((id) => ({
    id,
    sku: null,
    product: { id: "gid://shopify/Product/0", title: "Test product", status: "ACTIVE" },
  }))
  return JSON.stringify({ data: { nodes } })
}
