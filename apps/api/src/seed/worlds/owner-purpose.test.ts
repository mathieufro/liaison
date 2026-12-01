// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A world's owner agent purpose reaches the model through the charter, cut at
// AGENT_PURPOSE_SUMMARY_MAX: a longer one lost its last sentence (the saas and
// studio packs' docs link) before the model ever read it.

import { describe, expect, it } from "bun:test"
import { AGENT_PURPOSE_SUMMARY_MAX, summarizeAgentPurpose } from "~/modules/agent/context/context"
import { PRODUCTS_AGENT_NATIVE_SPECS } from "~/seed/tiers/demo/seed-agent-native"
import { SAAS_AGENT_NATIVE_SPECS } from "~/seed/worlds/saas/agent-native"
import { STUDIO_AGENT_NATIVE_SPECS } from "~/seed/worlds/studio/agent-native"

describe("each world's owner agent purpose fits the charter whole", () => {
  for (const [world, specs] of [
    ["products", PRODUCTS_AGENT_NATIVE_SPECS],
    ["saas", SAAS_AGENT_NATIVE_SPECS],
    ["studio", STUDIO_AGENT_NATIVE_SPECS],
  ] as const) {
    it(world, () => {
      expect(specs.ownerAgentPurpose.length).toBeLessThanOrEqual(AGENT_PURPOSE_SUMMARY_MAX)
      expect(summarizeAgentPurpose(specs.ownerAgentPurpose)).toBe(specs.ownerAgentPurpose)
    })
  }

  it("the saas and studio packs keep their docs link", () => {
    for (const specs of [SAAS_AGENT_NATIVE_SPECS, STUDIO_AGENT_NATIVE_SPECS]) {
      expect(summarizeAgentPurpose(specs.ownerAgentPurpose)).toContain(
        "liaison.sh/docs/getting-started/what-liaison-covers",
      )
    }
  })
})
