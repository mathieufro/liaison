// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A still of a track's last picture, shown under a freshly attached <video>
// until that element presents its own first frame. A tile that moves between
// the grid, the stage and the filmstrip gets a new element, and a new element
// paints nothing until the next decoded frame: without the still, the tile
// flashed empty for a frame or more. The still comes from another element the
// same track is still attached to, or from the element it just left.

/** A still older than this is not shown (the person may have moved, or turned the camera off). */
export const SNAPSHOT_MAX_AGE_MS = 2000
/** Stills are scaled down to this width: they are on screen for a frame or two. */
export const SNAPSHOT_MAX_W = 640

interface Still {
  url: string
  at: number
}

const stills = new WeakMap<object, Still>()

/** A JPEG data URL of the element's current frame, or null when it has none. */
export type FrameGrabber = (video: HTMLVideoElement) => string | null

export const grabFrame: FrameGrabber = (video) => {
  const w = video.videoWidth
  const h = video.videoHeight
  if (!w || !h) return null
  const scale = Math.min(1, SNAPSHOT_MAX_W / w)
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  const ctx = canvas.getContext("2d")
  if (!ctx) return null
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL("image/jpeg", 0.85)
  } catch {
    return null
  }
}

/** Keeps the element's current frame as the track's still (on detach). */
export function rememberFrame(
  track: object,
  video: HTMLVideoElement,
  now = Date.now(),
  grab: FrameGrabber = grabFrame,
): void {
  const url = grab(video)
  if (url) stills.set(track, { url, at: now })
}

/**
 * The still to show under a new element for this track: a frame from another
 * element it is attached to (freshest), else the one kept when it left an
 * element, if recent enough. Null: nothing to show, the tile stays as it was.
 */
export function stillFor(
  track: object & { attachedElements?: HTMLMediaElement[] },
  except: HTMLVideoElement | null,
  now = Date.now(),
  grab: FrameGrabber = grabFrame,
): string | null {
  for (const el of track.attachedElements ?? []) {
    if (el === except || !(el instanceof HTMLVideoElement)) continue
    const url = grab(el)
    if (url) {
      stills.set(track, { url, at: now })
      return url
    }
  }
  const kept = stills.get(track)
  if (kept && now - kept.at <= SNAPSHOT_MAX_AGE_MS) return kept.url
  return null
}
