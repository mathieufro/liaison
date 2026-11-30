// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it, vi } from "vitest"
import { isSvgType, previewableBlob, rasterSize, SVG_PREVIEW_MAX_SIDE } from "./svg-preview"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("SVG previews", () => {
  it("knows an SVG by its type, parameters and case aside", () => {
    expect(isSvgType("image/svg+xml")).toBe(true)
    expect(isSvgType("Image/SVG+XML; charset=utf-8")).toBe(true)
    expect(isSvgType("image/png")).toBe(false)
    expect(isSvgType(null)).toBe(false)
  })

  it("sizes the raster to the cap, keeping the shape, with a default box for a sizeless SVG", () => {
    expect(rasterSize(100, 50)).toEqual({ width: SVG_PREVIEW_MAX_SIDE, height: 1024 })
    expect(rasterSize(4096, 8192)).toEqual({ width: 1024, height: SVG_PREVIEW_MAX_SIDE })
    expect(rasterSize(0, 0)).toEqual({ width: SVG_PREVIEW_MAX_SIDE, height: 1024 })
  })

  it("passes any other picture through untouched", async () => {
    const png = new Blob(["x"], { type: "image/png" })
    expect(await previewableBlob(png)).toBe(png)
  })

  it("never hands back the SVG bytes: an SVG becomes a PNG, or nothing when it cannot be drawn", async () => {
    vi.stubGlobal("URL", { createObjectURL: () => "blob:svg", revokeObjectURL: () => {} })
    class FakeImage {
      naturalWidth = 64
      naturalHeight = 32
      decoding = ""
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_v: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal("Image", FakeImage)
    const drawImage = vi.fn()
    const realCreate = document.createElement.bind(document)
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      if (tag !== "canvas") return realCreate(tag)
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage }),
        toBlob: (cb: (b: Blob | null) => void, type: string) => cb(new Blob(["png"], { type })),
      }
    }) as never)
    const svg = new Blob(["<svg onload=alert(1)/>"], { type: "image/svg+xml" })
    const out = await previewableBlob(svg)
    expect(out?.type).toBe("image/png")
    expect(out).not.toBe(svg)
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, SVG_PREVIEW_MAX_SIDE, 1024)

    class BrokenImage extends FakeImage {
      override set src(_v: string) {
        queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal("Image", BrokenImage)
    expect(await previewableBlob(svg)).toBeNull()
  })
})
