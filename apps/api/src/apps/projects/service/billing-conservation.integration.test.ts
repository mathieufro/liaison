// SPDX-License-Identifier: FSL-1.1-ALv2
//
// No minute lost, none billed twice. Random projects on the real database: task trees, planned and
// not, closed and reopened, moved under each other; time added late, moved between tasks, reduced
// and deleted; lines billed, set to 0, raised, left out; two cards; credits; billing changed between
// hourly, daily, a retainer and a fixed price. After every step, for the project:
//
//   entered = counted by a live claim + left off + inside a fee or a price + still offered
//
// read from the tables with the rules written again here, never with the code under test. A line
// billed by its time claims exactly the minutes it shows, and all the lines together never bill more
// minutes than were ever entered.
//
// Seeds are fixed. A longer run: LIAISON_CONSERVATION_SEEDS=200 (per profile), and
// LIAISON_CONSERVATION_FROM=1000 to start elsewhere, LIAISON_CONSERVATION_PROFILE=trees for one.
// This file: every profile but `all`.
//
// The world, its profiles and the conservation check are __tests__/conservation-world.ts; the
// profiles are split over two files so no one file holds a unit shard for minutes.

import { describe, expect, it } from "bun:test"
import {
  FROM,
  ONLY,
  PROFILES,
  SEEDS,
  useConservationWorld,
  World,
} from "./__tests__/conservation-world"

useConservationWorld()

describe("every minute of a project is counted once, or still offered", () => {
  // Every profile but `all`, which billing-conservation-all runs.
  for (const p of PROFILES.filter((p) => p.name !== "all")) {
    if (ONLY && ONLY !== p.name) continue
    const seeds = SEEDS > 0 ? Array.from({ length: SEEDS }, (_, i) => FROM + i) : p.seeds
    for (const seed of seeds) {
      it(`${p.name}, seed ${seed}`, async () => {
        await new World(p, seed).run()
        expect(true).toBe(true)
      }, 120_000)
    }
  }
})
