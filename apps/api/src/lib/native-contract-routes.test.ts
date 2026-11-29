// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Every route the native apps' contract registers (lib/native-contract.ts) is
// one the app really mounts, with that method and full path. A registration
// with a typo, or for a route that was never mounted, would check nothing.
import { describe, expect, test } from "bun:test"
import { app } from "~/app"
import { nativeRouteContracts, unservedNativeContracts } from "~/lib/native-contract"

describe("native contract registrations", () => {
  test("the app loads the registrations", () => {
    expect(nativeRouteContracts().length).toBeGreaterThan(0)
  })

  test("every registered route is mounted with its method and path", () => {
    expect(unservedNativeContracts(app.routes)).toEqual([])
  })
})
