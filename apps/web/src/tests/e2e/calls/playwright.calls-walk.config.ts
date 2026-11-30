// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls walk-box lane (P2 T2.7): headless Chromium users against a live
// `walk:up --calls` box, never the local e2e stack (the main config's
// `*.scenario.test.ts` match never picks these `*.calls-walk.ts` files up).
// Every scenario skips unless the CALLS_WALK_* environment names a box
// (walk-harness.ts). One worker: the scenarios share the box's people.

import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: ".",
  testMatch: "*.calls-walk.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 6 * 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: { headless: true, trace: "off" },
})
