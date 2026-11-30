// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/**
 * Which version of each approval request the person has seen (the web's
 * `reviewedPayloadHash`, approvals-store.ts): an Approve is bound to the payloadHash of
 * the version the person was shown, never to a newer one they have not read.
 *
 * - [noteShown] the first time a card draws a request: that version is the one seen;
 * - a request that changed since ([changedSinceSeen]) shows "This request was changed after
 *   you first saw it..." and Approve stays bound to the seen version until [acknowledge]
 *   ("I have read the new version");
 * - the person's own edit ([edited]) makes the edited version the seen one.
 *
 * The server refuses an approve whose hash is not the current one (409 `payload_changed`),
 * so a bound-but-stale Approve fails closed instead of approving unseen content.
 */
class SeenPayloads {
    private val _seen = MutableStateFlow<Map<String, String>>(emptyMap())

    /** Approval id to the payloadHash the person has seen. */
    val seen: StateFlow<Map<String, String>> = _seen.asStateFlow()

    /** A card drew [id] at [payloadHash]; the first version drawn is the one seen. */
    fun noteShown(id: String, payloadHash: String?) {
        if (payloadHash.isNullOrEmpty()) return
        _seen.update { if (it.containsKey(id)) it else it + (id to payloadHash) }
    }

    /** The hash an Approve sends: the version seen, else (never drawn) the current one. */
    fun hashToApprove(id: String, currentHash: String?): String? = _seen.value[id] ?: currentHash

    /** The request changed after the person first saw it. */
    fun changedSinceSeen(id: String, currentHash: String?): Boolean {
        val seen = _seen.value[id] ?: return false
        return !currentHash.isNullOrEmpty() && seen != currentHash
    }

    /** "I have read the new version": the current version becomes the seen one. */
    fun acknowledge(id: String, currentHash: String?) {
        if (currentHash.isNullOrEmpty()) return
        _seen.update { it + (id to currentHash) }
    }

    /** The person's own edit saved: its new version is the one they saw. */
    fun edited(id: String, newHash: String) = acknowledge(id, newHash)

    fun forget(id: String) = _seen.update { it - id }

    fun clear() {
        _seen.value = emptyMap()
    }
}
