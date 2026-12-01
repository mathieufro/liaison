// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The CJK face's embedded font program must be a valid CFF that draws every glyph with its own
// font dict. fontkit's subsetter wrote a header FreeType refuses (so poppler drew empty boxes) and
// credited glyphs to the wrong font dict (so a glyph returning to an earlier dict lost its local
// subroutines). This reads the font program back out of a rendered PDF and checks both.
import { describe, expect, it } from "bun:test"
import { inflateSync } from "node:zlib"
import type { DrawCommand } from "@liaison/shared"
import fontkit from "@pdf-lib/fontkit"
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib"
import { CFF_SUBSET_HEADER_OFFSIZE } from "./cff-subset-repair"
import { replayDrawCommands } from "./replay"
import { faceBytes, needsCjkFace } from "./unicode-fonts"

// A Japanese name and address whose glyphs come from several of Noto Sans JP's font dicts, in an
// order that returns to an earlier one (the last kanji).
const JAPANESE = "山田 太郎 多摩区登戸3147 グランドゥール登戸303 川崎市"

// ── A minimal CFF reader (Adobe TN 5176) ────────────────────────────────────────────────────────

interface CffIndex {
  items: Uint8Array[]
  end: number
}

function readOffset(b: Uint8Array, at: number, size: number): number {
  let v = 0
  for (let i = 0; i < size; i++) v = v * 256 + (b[at + i] as number)
  return v
}

function readIndex(b: Uint8Array, at: number): CffIndex {
  const count = readOffset(b, at, 2)
  if (count === 0) return { items: [], end: at + 2 }
  const offSize = b[at + 2] as number
  const offsets: number[] = []
  for (let i = 0; i <= count; i++) offsets.push(readOffset(b, at + 3 + i * offSize, offSize))
  const dataStart = at + 3 + (count + 1) * offSize - 1
  const items = offsets
    .slice(0, -1)
    .map((o, i) => b.subarray(dataStart + o, dataStart + (offsets[i + 1] as number)))
  return { items, end: dataStart + (offsets[count] as number) }
}

/** A DICT as operator -> operands; two-byte operators are keyed 1200 + second byte. */
function readDict(d: Uint8Array): Map<number, number[]> {
  const out = new Map<number, number[]>()
  let operands: number[] = []
  let i = 0
  while (i < d.length) {
    const b0 = d[i] as number
    if (b0 <= 21) {
      const op = b0 === 12 ? 1200 + (d[i + 1] as number) : b0
      i += b0 === 12 ? 2 : 1
      out.set(op, operands)
      operands = []
    } else if (b0 === 28) {
      operands.push((((d[i + 1] as number) << 24) >> 16) | (d[i + 2] as number))
      i += 3
    } else if (b0 === 29) {
      operands.push(readOffset(d, i + 1, 4) | 0)
      i += 5
    } else if (b0 === 30) {
      // A real: skip its nibbles, the reader needs integers only.
      i += 1
      while (i < d.length) {
        const byte = d[i++] as number
        if ((byte & 0x0f) === 0x0f || byte >> 4 === 0x0f) break
      }
      operands.push(Number.NaN)
    } else if (b0 >= 32 && b0 <= 246) {
      operands.push(b0 - 139)
      i += 1
    } else if (b0 >= 247 && b0 <= 250) {
      operands.push((b0 - 247) * 256 + (d[i + 1] as number) + 108)
      i += 2
    } else if (b0 >= 251 && b0 <= 254) {
      operands.push(-(b0 - 251) * 256 - (d[i + 1] as number) - 108)
      i += 2
    } else {
      throw new Error(`unexpected DICT byte ${b0}`)
    }
  }
  return out
}

interface ParsedCff {
  offSize: number
  /** Per glyph (CID), the local subroutines of its font dict. */
  localSubrsOf: (gid: number) => Uint8Array[]
}

function parseCidCff(b: Uint8Array): ParsedCff {
  const hdrSize = b[2] as number
  const names = readIndex(b, hdrSize)
  const top = readIndex(b, names.end)
  const topDict = readDict(top.items[0] as Uint8Array)
  const fdSelectAt = topDict.get(1237)?.[0] as number
  const fdArrayAt = topDict.get(1236)?.[0] as number
  const nGlyphs = readIndex(b, topDict.get(17)?.[0] as number).items.length
  const fdOfGlyph: number[] = []
  const format = b[fdSelectAt] as number
  if (format === 0) {
    for (let g = 0; g < nGlyphs; g++) fdOfGlyph.push(b[fdSelectAt + 1 + g] as number)
  } else if (format === 3) {
    const nRanges = readOffset(b, fdSelectAt + 1, 2)
    for (let r = 0; r < nRanges; r++) {
      const first = readOffset(b, fdSelectAt + 3 + r * 3, 2)
      const fd = b[fdSelectAt + 5 + r * 3] as number
      const next = readOffset(b, fdSelectAt + 6 + r * 3, 2)
      for (let g = first; g < next; g++) fdOfGlyph[g] = fd
    }
  } else {
    throw new Error(`FDSelect format ${format}`)
  }
  const subrsOfFd = readIndex(b, fdArrayAt).items.map((fdBytes) => {
    const [size, offset] = readDict(fdBytes).get(18) as [number, number]
    const priv = readDict(b.subarray(offset, offset + size))
    const subrs = priv.get(19)?.[0]
    return subrs === undefined ? [] : readIndex(b, offset + subrs).items
  })
  return {
    offSize: b[3] as number,
    localSubrsOf: (gid) => subrsOfFd[fdOfGlyph[gid] as number] ?? [],
  }
}

// ── The source font, through fontkit's own reader ───────────────────────────────────────────────

interface SourceCff {
  fdForGlyph(gid: number): number | null
  topDict: { FDArray: Array<{ Private?: { Subrs?: Array<{ offset: number; length: number }> } }> }
  stream: { buffer: Uint8Array }
}

interface SourceGlyph {
  id: number
  path: unknown
  _usedSubrs: Record<string, boolean>
}

interface SourceFont {
  "CFF ": SourceCff
  glyphForCodePoint(cp: number): SourceGlyph
  getGlyph(gid: number): SourceGlyph
}

function sourceFont(): SourceFont {
  return fontkit.create(Buffer.from(faceBytes("cjk"))) as unknown as SourceFont
}

async function embeddedCjkProgram(text: string): Promise<{ program: Uint8Array; gids: number[] }> {
  const commands: DrawCommand[] = [
    { op: "embedFont", ref: "f1", standardFont: "Helvetica" },
    { op: "addPage", width: 595, height: 842 },
    { op: "drawText", page: 0, text, x: 40, y: 800, size: 11, font: "f1" },
  ]
  const doc = await PDFDocument.load(await replayDrawCommands(commands), { updateMetadata: false })
  let program: Uint8Array | null = null
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue
    if (String(obj.dict.get(PDFName.of("Subtype"))) !== "/CIDFontType0C") continue
    const filter = String(obj.dict.get(PDFName.of("Filter")) ?? "")
    program = filter === "/FlateDecode" ? new Uint8Array(inflateSync(obj.contents)) : obj.contents
  }
  if (!program) throw new Error("no CFF font program embedded")
  // pdf-lib's subset keeps glyphs in first-use order after .notdef: CID n is the n-th new glyph.
  const source = sourceFont()
  const gids: number[] = [0]
  for (const ch of text) {
    if (!needsCjkFace(ch)) continue
    const g = source.glyphForCodePoint(ch.codePointAt(0) ?? 0).id
    if (!gids.includes(g)) gids.push(g)
  }
  return { program, gids }
}

describe("CJK font program embedded in a PDF", () => {
  it("carries a CFF header offSize FreeType accepts (1 to 4)", async () => {
    const { program } = await embeddedCjkProgram(JAPANESE)
    expect(program[0]).toBe(1) // CFF major version
    expect(program[3]).toBe(CFF_SUBSET_HEADER_OFFSIZE)
  })

  it("draws every glyph with its own font dict's local subroutines", async () => {
    const { program, gids } = await embeddedCjkProgram(JAPANESE)
    const parsed = parseCidCff(program)
    expect(parsed.offSize).toBeGreaterThanOrEqual(1)
    expect(parsed.offSize).toBeLessThanOrEqual(4)
    const source = sourceFont()
    const cff = source["CFF "]
    const checkedSubrs: number[] = []
    for (const [cid, gid] of gids.entries()) {
      if (cid === 0) continue
      const fd = cff.fdForGlyph(gid) as number
      const srcSubrs = cff.topDict.FDArray[fd]?.Private?.Subrs ?? []
      const subsetSubrs = parsed.localSubrsOf(cid)
      // The glyph's font dict in the subset is its own: the same subroutine table, slot for slot.
      expect({ cid, count: subsetSubrs.length }).toEqual({ cid, count: srcSubrs.length })
      const g = source.getGlyph(gid)
      void g.path // parsing the path records the subroutines the glyph calls
      for (const k of Object.keys(g._usedSubrs)) {
        const i = Number(k)
        const want = srcSubrs[i] as { offset: number; length: number }
        const bytes = cff.stream.buffer.subarray(want.offset, want.offset + want.length)
        // A subroutine the glyph calls survives intact, not as a stub `return`.
        expect({ cid, subr: i, bytes: Array.from(subsetSubrs[i] ?? []) }).toEqual({
          cid,
          subr: i,
          bytes: Array.from(bytes),
        })
        checkedSubrs.push(i)
      }
    }
    expect(checkedSubrs.length).toBeGreaterThan(0)
  })
})
