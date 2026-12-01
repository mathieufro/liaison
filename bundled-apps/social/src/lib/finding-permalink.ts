// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHERE A FINDING LIVES AT ITS SOURCE, for findings stored without a permalink.
// A comment that arrived through a Meta webhook carries no permalink (the
// delivery has ids, not links), and Graph omits `permalink_url` on some polled
// comments too. Without one the finding has no "Open at source" link. Reads
// fill it in (reads.ts), so every finding stored before the ingest path built
// links gets one too, with no write and no sweep:
//
// - Facebook: the comment's web URL built from its ids (facebook-links.ts),
//   else the post's.
// - Instagram: a comment has no web URL of its own (Instagram links use a
//   shortcode the ids do not give), so the post it sits under: the post link
//   the finding kept, else the watched post's own permalink.
// - YouTube: the adapters always store one.

import { facebookCommentUrl, facebookPostUrl } from "./facebook-links"

interface FindingLike {
  platform?: unknown
  external_id?: unknown
  parent_external_id?: unknown
  relation?: unknown
  permalink?: unknown
  metadata?: unknown
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null
}

/** An https link, or null (never a script or a relative path). */
export function httpsLink(v: unknown): string | null {
  const s = str(v)
  return s && /^https:\/\/[^\s]+$/i.test(s) && s.length <= 2000 ? s : null
}

function postPermalink(row: FindingLike): string | null {
  const metadata = row.metadata
  if (!metadata || typeof metadata !== "object") return null
  return httpsLink((metadata as { postPermalink?: unknown }).postPermalink)
}

/**
 * The link a finding opens at its source, from the row alone: its own
 * permalink, else one built from its ids (Facebook), else its post's.
 * `parentPermalink` is the stored permalink of the post it sits under, when
 * the caller has it (Instagram).
 */
export function findingPermalink(
  row: FindingLike,
  parentPermalink: string | null = null,
): string | null {
  const own = httpsLink(row.permalink)
  if (own) return own
  const platform = str(row.platform)?.toLowerCase()
  if (platform === "facebook") {
    const id = str(row.external_id)
    const parent = str(row.parent_external_id)
    const built =
      row.relation === "comment_on_our_content" || parent
        ? facebookCommentUrl(id, parent)
        : facebookPostUrl(id)
    if (built) return built
  }
  return postPermalink(row) ?? httpsLink(parentPermalink)
}

/** Whether a row needs its parent post's permalink to get a link. */
export function needsParentPermalink(row: FindingLike): boolean {
  return findingPermalink(row) === null && str(row.parent_external_id) !== null
}
