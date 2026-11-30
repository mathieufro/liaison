// SPDX-License-Identifier: FSL-1.1-ALv2
//
// An SVG attachment's preview, drawn as a picture and never as a document.
//
// An SVG can carry script. Drawn by an `<img>` it runs nothing and loads
// nothing (the browser draws images in a static mode), but an object URL of the
// SVG bytes is a same-origin document the moment someone opens it on its own
// ("Open image in new tab"), and its script would then run as the app. So the
// preview is the SVG drawn once into a canvas by an `<img>`, and what the page
// gets is that canvas's PNG: a raster picture with nothing left to run. The
// file itself is unchanged and still downloads as the SVG it is.

/** The longest side of the raster, in pixels: sharp in the lightbox, bounded in memory. */
export const SVG_PREVIEW_MAX_SIDE = 2048
/** The size an SVG without its own width and height is drawn at (the browser's default box). */
const DEFAULT_BOX = { width: 300, height: 150 }

export function isSvgType(type: string | null | undefined): boolean {
  const base = (type ?? "").split(";")[0]?.trim().toLowerCase() ?? ""
  return base === "image/svg+xml"
}

/** The raster size for a picture of `w` x `h`: scaled up or down so its longest side fits the cap. */
export function rasterSize(w: number, h: number): { width: number; height: number } {
  const width = w > 0 ? w : DEFAULT_BOX.width
  const height = h > 0 ? h : DEFAULT_BOX.height
  const scale = SVG_PREVIEW_MAX_SIDE / Math.max(width, height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/**
 * The PNG of an SVG blob, or null when the browser cannot draw it (malformed
 * SVG, no canvas): callers then show the file's card.
 */
export async function rasterizeSvg(svg: Blob): Promise<Blob | null> {
  const source = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
  try {
    const img = new Image()
    img.decoding = "async"
    const loaded = new Promise<boolean>((resolve) => {
      img.onload = () => resolve(true)
      img.onerror = () => resolve(false)
    })
    img.src = source
    if (!(await loaded)) return null
    const { width, height } = rasterSize(img.naturalWidth, img.naturalHeight)
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext("2d")
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, width, height)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"))
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(source)
  }
}

/**
 * The bytes a preview may show for `blob`: the blob itself for any other type,
 * the PNG for an SVG, null when an SVG cannot be drawn.
 */
export async function previewableBlob(
  blob: Blob,
  declaredType?: string | null,
): Promise<Blob | null> {
  if (!isSvgType(blob.type || declaredType)) return blob
  return rasterizeSvg(blob)
}
