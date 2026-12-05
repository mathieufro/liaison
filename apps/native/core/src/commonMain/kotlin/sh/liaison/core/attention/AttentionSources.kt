// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.attention

/**
 * The attention feed's per-source errors, split the way the web shell splits them
 * (apps/web/src/modules/shell/attention-store.ts `splitUpdating`). A source whose stored list was
 * too old to serve (its reader was away for a while) comes back with no items and
 * [REFRESHING_MESSAGE] while the server recomputes it, which takes a second or two: the app shows
 * it as updating and reads the feed again, never as "could not load". Past [UPDATING_GRACE_MS] it
 * counts as failed, so a stalled refresh is never hidden.
 */
object AttentionSources {
    /** packages/shared/src/types/attention.ts ATTENTION_SOURCE_REFRESHING_MESSAGE, byte for byte. */
    const val REFRESHING_MESSAGE: String = "This list is out of date and is being refreshed."

    /** How long a refreshing source reads as updating rather than failed (web: UPDATING_GRACE_MS). */
    const val UPDATING_GRACE_MS: Long = 20_000

    /** While a source is updating, the feed is read again this often (web: UPDATING_RECHECK_MS). */
    const val UPDATING_RECHECK_MS: Long = 3_000

    /** One source error of the feed: its app and message. */
    data class SourceError(val app: String, val message: String)

    /** The sources to show as failed, the ones still updating within their grace, and [since] to keep. */
    data class Split(val failed: List<String>, val updating: List<String>, val since: Map<String, Long>)

    /**
     * Splits [errors]. [since] is when each source was first seen refreshing in this stretch (the
     * previous [Split.since]; a source no longer refreshing is forgotten).
     */
    fun split(errors: List<SourceError>, since: Map<String, Long>, nowMillis: Long): Split {
        val refreshing = errors.filter { it.message == REFRESHING_MESSAGE }.map { it.app }.toSet()
        val kept = refreshing.associateWith { since[it] ?: nowMillis }
        val updating = refreshing.filter { nowMillis - kept.getValue(it) < UPDATING_GRACE_MS }.sorted()
        val failed = errors.filter { !(it.message == REFRESHING_MESSAGE && it.app in updating) }.map { it.app }.distinct()
        return Split(failed = failed, updating = updating, since = kept)
    }
}
