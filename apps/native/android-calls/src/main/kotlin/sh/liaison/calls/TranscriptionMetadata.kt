// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import org.json.JSONException
import org.json.JSONObject

/**
 * The call's transcription state as the server writes it into the media room's metadata,
 * so a phone learns of a switch-off from the media connection itself, without the app's
 * socket (closed in the background): `{"v":1,"transcription":<bool>,"transcriptionOffAt":<iso|null>}`.
 * Best effort: the chunk endpoint's refusal of pieces captured after the switch-off stays
 * the hard guarantee.
 */
object TranscriptionMetadata {
    /**
     * True only when [metadata] is that shape (v 1) and says transcription is off. Anything
     * else (no metadata, another version, invalid JSON, a missing or non-boolean flag) is
     * ignored: false.
     */
    fun saysOff(metadata: String?): Boolean {
        if (metadata.isNullOrBlank()) return false
        return try {
            val o = JSONObject(metadata)
            val v = o.opt("v")
            if (v !is Int || v != 1) return false
            val t = o.opt("transcription")
            t is Boolean && !t
        } catch (_: JSONException) {
            false
        }
    }
}
