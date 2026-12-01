// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Repairs @pdf-lib/fontkit's CFF subsetter, the one that subsets the CJK face (Noto Sans JP is an
// OpenType font with CFF outlines; the Liberation faces are TrueType and never reach it).
//
// fontkit 1.1.1 writes two defects into every CFF subset it emits:
//
// 1. The CFF header's absolute offset size (offSize) is taken from `this.cff.length`, a field that
//    only exists on CFF2 tables, and lands as an arbitrary byte (24 for Noto Sans JP). The CFF spec
//    allows 1 to 4. FreeType rejects the header ("not a CFF font header"), so poppler (pdftoppm,
//    pdftotext's renderer, every viewer built on it) refuses the embedded font and draws empty
//    boxes, while Ghostscript and pdf.js, which ignore the byte, render it.
// 2. For a CID-keyed font (Noto Sans JP has 18 font dicts), each glyph's FDSelect entry and its
//    used local subroutines are credited to the LAST font dict added to the subset rather than the
//    glyph's own. Once a glyph returns to an earlier font dict, it is drawn with another dict's
//    local subroutines, which no longer exist there: the glyph renders wrong or not at all.
//
// The repair is applied to the subsetter's prototype, once per process, from a live subset object:
// the class is not exported. It replaces `subsetFontdict` with a version that maps each source font
// dict to its index in the subset, and runs `encode` with a header offSize of 4.

/** The parts of fontkit's CFFSubset this repair touches. */
interface CffSubsetInternals {
  glyphs: number[]
  cff: {
    topDict: { FDArray: Array<Record<string, unknown>> }
    fdForGlyph(gid: number): number | null
    length?: number
  }
  font: { getGlyph(gid: number): { path: unknown; _usedSubrs?: Record<string, boolean> } }
  subsetSubrs(subrs: unknown[], used: Record<string, boolean>): unknown[]
  subsetFontdict(topDict: Record<string, unknown>): void
  encode(stream: unknown): void
}

const REPAIRED = Symbol.for("liaison.cffSubsetRepaired")

/** The header offSize every repaired subset carries: 4 holds any offset a font can have. */
export const CFF_SUBSET_HEADER_OFFSIZE = 4

function subsetFontdict(this: CffSubsetInternals, topDict: Record<string, unknown>): void {
  const fdArray: Array<Record<string, unknown>> = []
  const fds: number[] = []
  const indexOf = new Map<number, number>()
  const usedSubrs: Array<Record<string, boolean>> = []
  for (const gid of this.glyphs) {
    const fd = this.cff.fdForGlyph(gid)
    if (fd == null) continue
    let index = indexOf.get(fd)
    if (index === undefined) {
      index = fdArray.length
      indexOf.set(fd, index)
      fdArray.push({ ...this.cff.topDict.FDArray[fd] })
      usedSubrs.push({})
    }
    fds.push(index)
    const glyph = this.font.getGlyph(gid)
    void glyph.path // parsing the path records the subroutines the glyph calls
    const used = usedSubrs[index] as Record<string, boolean>
    for (const subr in glyph._usedSubrs) used[subr] = true
  }
  for (const [i, dict] of fdArray.entries()) {
    delete dict.FontName
    const priv = dict.Private as { Subrs?: unknown[] } | null | undefined
    if (priv?.Subrs) {
      dict.Private = { ...priv, Subrs: this.subsetSubrs(priv.Subrs, usedSubrs[i] ?? {}) }
    }
  }
  topDict.FDArray = fdArray
  topDict.FDSelect = { version: 0, fds }
}

/**
 * Patch the CFF subsetter behind `font` (a fontkit font with CFF outlines). Idempotent; a font with
 * TrueType outlines has another subsetter and is left alone.
 */
export function repairCffSubsetter(font: { createSubset(): unknown }): void {
  const subset = font.createSubset() as object
  const proto = Object.getPrototypeOf(subset) as CffSubsetInternals & { [REPAIRED]?: boolean }
  if (proto[REPAIRED] || typeof proto.subsetFontdict !== "function") return
  const encode = proto.encode
  proto.subsetFontdict = subsetFontdict
  proto.encode = function (this: CffSubsetInternals, stream: unknown) {
    const cff = this.cff
    // `encode` writes the header's offSize from `this.cff.length`.
    this.cff = Object.create(cff, { length: { value: CFF_SUBSET_HEADER_OFFSIZE } })
    try {
      encode.call(this, stream)
    } finally {
      this.cff = cff
    }
  }
  proto[REPAIRED] = true
}
