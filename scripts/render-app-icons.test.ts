// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The app icons are the favicon mark (scripts/render-app-icons.ts renders them).
// Every PNG the script writes, and every PNG embedded in the desktop .icns and
// .ico, is decoded here and sampled at two points: the centre of the dot, which
// must be the light mark colour, and a point of the dark background.
//
// The decoder is local and pure (node:zlib), so this runs on any host.

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { inflateSync } from "node:zlib"
import { BACKGROUND, DESKTOP_FILES, MARK } from "./render-app-icons"

const ROOT = path.resolve(import.meta.dir, "..")
const DESKTOP_ICONS = "apps/desktop/src-tauri/icons"
// Channel tolerance. `tauri icon` downsamples the 1024 render with a smoothing
// filter, and at 32 px the 5 px dot comes out 7 levels under the mark colour;
// the two colours are more than 200 levels apart, so 8 still tells them apart.
const TOLERANCE = 8

type Image = {
  width: number
  height: number
  colorType: number
  channels: number
  pixels: Uint8Array
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Decodes an 8 bit, non interlaced PNG (grey, RGB, palette, grey alpha, RGBA) to RGBA. */
function decodePng(data: Buffer): Image {
  if (!data.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG")
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  let palette: Buffer | null = null
  let transparency: Buffer | null = null
  const idat: Buffer[] = []
  while (offset < data.length) {
    const length = data.readUInt32BE(offset)
    const type = data.toString("latin1", offset + 4, offset + 8)
    const body = data.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === "IHDR") {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      const bitDepth = body[8]
      colorType = body[9]
      if (bitDepth !== 8 || body[12] !== 0)
        throw new Error(`unsupported PNG: depth ${bitDepth}, interlace ${body[12]}`)
    } else if (type === "PLTE") palette = body
    else if (type === "tRNS") transparency = body
    else if (type === "IDAT") idat.push(body)
    else if (type === "IEND") break
  }
  const channelsByType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
  const channels = channelsByType[colorType]
  if (!channels) throw new Error(`unsupported colour type ${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const unfiltered = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? unfiltered[y * stride + x - channels] : 0
      const up = y > 0 ? unfiltered[(y - 1) * stride + x] : 0
      const upLeft = y > 0 && x >= channels ? unfiltered[(y - 1) * stride + x - channels] : 0
      let predictor = 0
      if (filter === 1) predictor = left
      else if (filter === 2) predictor = up
      else if (filter === 3) predictor = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      unfiltered[y * stride + x] = (line[x] + predictor) & 0xff
    }
  }
  const pixels = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const s = unfiltered.subarray(i * channels, (i + 1) * channels)
    let rgba: number[]
    if (colorType === 0) rgba = [s[0], s[0], s[0], 255]
    else if (colorType === 2) rgba = [s[0], s[1], s[2], 255]
    else if (colorType === 4) rgba = [s[0], s[0], s[0], s[1]]
    else if (colorType === 6) rgba = [s[0], s[1], s[2], s[3]]
    else {
      if (!palette) throw new Error("palette PNG without PLTE")
      const index = s[0]
      rgba = [
        palette[index * 3],
        palette[index * 3 + 1],
        palette[index * 3 + 2],
        transparency?.[index] ?? 255,
      ]
    }
    pixels.set(rgba, i * 4)
  }
  return { width, height, colorType, channels, pixels }
}

/** Every PNG stream embedded in a container file (.icns, .ico). */
function embeddedPngs(data: Buffer): Buffer[] {
  const found: Buffer[] = []
  let at = data.indexOf(SIGNATURE)
  while (at !== -1) {
    const end = data.indexOf(Buffer.from("IEND"), at)
    if (end === -1) break
    found.push(data.subarray(at, end + 8))
    at = data.indexOf(SIGNATURE, end)
  }
  return found
}

function hex(colour: string): number[] {
  return [1, 3, 5].map((i) => Number.parseInt(colour.slice(i, i + 2), 16))
}

/** RGBA of the pixel under a point given in the icon's own unit space. */
function sample(image: Image, x: number, y: number, units: number): number[] {
  const px = Math.floor((x / units) * image.width)
  const py = Math.floor((y / units) * image.height)
  const i = (py * image.width + px) * 4
  return Array.from(image.pixels.subarray(i, i + 4))
}

function expectColour(actual: number[], colour: string, label: string): void {
  const expected = hex(colour)
  const off =
    expected.some((c, i) => Math.abs(c - actual[i]) > TOLERANCE) || actual[3] < 255 - TOLERANCE
  expect(off ? `${label}: rgba(${actual.join(",")}) is not ${colour}` : "ok").toBe("ok")
}

// Points in the favicon's 32 unit space: the dot's centre and a background
// point clear of the L, inside the rounded square and the round launcher.
const DOT = [22, 20] as const
const PLAIN = [5, 16] as const

function expectMark(image: Image, label: string): void {
  expect(image.width).toBe(image.height)
  expectColour(sample(image, DOT[0], DOT[1], 32), MARK, `${label} dot`)
  expectColour(sample(image, PLAIN[0], PLAIN[1], 32), BACKGROUND, `${label} background`)
}

describe("desktop app icons rendered from the favicon", () => {
  for (const name of DESKTOP_FILES) {
    it(`desktop ${name} carries the mark`, () => {
      const data = readFileSync(path.join(ROOT, DESKTOP_ICONS, name))
      const images = name.endsWith(".png") ? [data] : embeddedPngs(data)
      expect(images.length).toBeGreaterThan(0)
      for (const [index, png] of images.entries()) expectMark(decodePng(png), `${name}#${index}`)
    })
  }
})
