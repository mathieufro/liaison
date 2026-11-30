// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import org.json.JSONException
import org.json.JSONObject

/** `{ error: { message, code? } }`. */
data class ApiError(val status: Int, val message: String, val code: String?)

/** The calls REST's JSON, for [OkHttpCallsApi] (org.json: the platform's, the real one in JVM tests). */
internal object ApiJson {
    fun joinGrant(body: String): JoinGrant? = try {
        val d = JSONObject(body).getJSONObject("data")
        val call = d.getJSONObject("call")
        val url = d.getString("url")
        // The media server URL is wss:// in production; ws:// only for a dev host.
        val ok = url.startsWith("wss://") || Regex("^ws://(localhost|127\\.0\\.0\\.1|10\\.0\\.2\\.2)(:\\d+)?(/.*)?$").matches(url)
        if (!ok) null else JoinGrant(
            callId = call.getString("id"),
            threadId = call.getString("threadId"),
            callStatus = call.optString("status", "active"),
            transcription = call.optBoolean("transcription", false),
            token = d.getString("token"),
            url = url,
            identity = d.getString("identity"),
            serverNowMs = d.getLong("serverNowMs"),
        )
    } catch (_: JSONException) {
        null
    }

    fun ringPoll(body: String): RingPoll? = try {
        val d = JSONObject(body).getJSONObject("data")
        RingPoll(d.getString("state"), if (d.isNull("callStatus")) null else d.optString("callStatus"))
    } catch (_: JSONException) {
        null
    }

    fun error(status: Int, body: String?): ApiError {
        val fallback = ApiError(status, "The call could not connect", null)
        if (body.isNullOrBlank()) return fallback
        return try {
            val e = JSONObject(body).getJSONObject("error")
            ApiError(status, e.optString("message", fallback.message), if (e.isNull("code")) null else e.optString("code"))
        } catch (_: JSONException) {
            fallback
        }
    }

    fun startBody(deviceId: String, ring: List<String>): String = JSONObject().apply {
        put("deviceId", deviceId)
        if (ring.isNotEmpty()) put("ring", org.json.JSONArray(ring))
    }.toString()

    fun deviceBody(deviceId: String): String = JSONObject().put("deviceId", deviceId).toString()

    fun leaveBody(deviceId: String, finalSeq: Int): String =
        JSONObject().put("deviceId", deviceId).put("finalSeq", finalSeq).toString()
}
