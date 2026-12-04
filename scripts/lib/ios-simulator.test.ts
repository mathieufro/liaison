// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import {
  FRESH_PREFIX,
  pickIosSimulator,
  resolveIosSimulatorUdid,
  staleFreshSimulators,
  withUdid,
  xcodeVersion,
} from "./ios-simulator"

const iphone = (udid: string, name: string, isAvailable = true) => ({ udid, name, isAvailable })
// The hosted macos-26 image's shape: runtimes on both sides of the pinned Xcode.
const SIMCTL = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
      iphone("A-262", "iPhone 17 Pro"),
      iphone("B-262", "iPhone 16e"),
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [iphone("A-265", "iPhone 17 Pro")],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [iphone("A-264", "iPhone 17")],
    "com.apple.CoreSimulator.SimRuntime.watchOS-26-2": [iphone("W", "iPhone watch?")],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-3": [
      { udid: "IPAD", name: "iPad Air 11-inch (M3)", isAvailable: true },
      iphone("GONE", "iPhone 17", false),
    ],
  },
})

describe("iOS simulator picker", () => {
  it("reads the Xcode version", () => {
    expect(xcodeVersion("Xcode 26.3\nBuild version 17C529\n")).toEqual([26, 3])
    expect(xcodeVersion("Xcode 26.4.1\nBuild version 17E202")).toEqual([26, 4, 1])
    expect(xcodeVersion("nothing")).toBeNull()
  })

  it("never picks a runtime newer than Xcode, skips iPads and unavailable devices", () => {
    // Xcode 26.3: 26.4 and 26.5 are too new; 26.3 holds only an iPad and an unavailable iPhone.
    expect(pickIosSimulator(SIMCTL, [26, 3])).toEqual({
      udid: "B-262",
      name: "iPhone 16e",
      runtime: "26.2",
      runtimeId: "com.apple.CoreSimulator.SimRuntime.iOS-26-2",
    })
  })

  it("takes the newest runtime Xcode can run, ignoring Xcode's patch version", () => {
    expect(pickIosSimulator(SIMCTL, [26, 4, 1])?.udid).toBe("A-264")
    expect(pickIosSimulator(SIMCTL, [26, 6])?.udid).toBe("A-265")
  })

  it("returns null when no iPhone fits", () => {
    expect(pickIosSimulator(SIMCTL, [26, 1])).toBeNull()
    expect(pickIosSimulator(JSON.stringify({ devices: {} }), [26, 3])).toBeNull()
  })

  it("LIAISON_IOS_SIM_UDID overrides the pick without asking simctl", () => {
    expect(resolveIosSimulatorUdid({ LIAISON_IOS_SIM_UDID: " MY-UDID " })).toBe("MY-UDID")
  })

  it("puts the UDID into the command after --exec", () => {
    expect(withUdid(["--exec", "xcodebuild", "-destination", "id={udid}"], "U1")).toEqual([
      "xcodebuild",
      "-destination",
      "id=U1",
    ])
    expect(withUdid([], "U1")).toEqual([])
  })

  it("knows the model and runtime a fresh simulator is created from", () => {
    const json = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
          {
            udid: "A",
            name: "iPhone 17 Pro",
            isAvailable: true,
            deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
          },
        ],
      },
    })
    expect(pickIosSimulator(json, [26, 3])).toEqual({
      udid: "A",
      name: "iPhone 17 Pro",
      runtime: "26.2",
      runtimeId: "com.apple.CoreSimulator.SimRuntime.iOS-26-2",
      deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
    })
  })

  it("deletes only the fresh simulators of dead runs, never a live run's or a dev one", () => {
    const json = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-26-2": [
          { udid: "DEAD", name: `${FRESH_PREFIX}111` },
          { udid: "LIVE", name: `${FRESH_PREFIX}222` },
          { udid: "DEV", name: "iPhone 17 Pro" },
          { udid: "OTHER", name: `${FRESH_PREFIX}333-extra` },
        ],
      },
    })
    expect(staleFreshSimulators(json, (pid) => pid === 222)).toEqual(["DEAD"])
  })

  it("takes the command after --exec whatever flags come before it", () => {
    expect(withUdid(["--fresh", "--exec", "xcodebuild", "id={udid}"], "U2")).toEqual([
      "xcodebuild",
      "id=U2",
    ])
  })
})
