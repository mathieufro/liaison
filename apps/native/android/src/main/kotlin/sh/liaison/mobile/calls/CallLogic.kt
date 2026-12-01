// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import java.time.Instant
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetCallTranscriptDataLinesItem
import sh.liaison.core.contract.WsCallRingCancelFrame
import sh.liaison.core.contract.WsCallRingFrame

/** A call's status on the wire (api service.ts `CallStatus`). */
enum class CallStatus(val wire: String) {
    SCHEDULED("scheduled"),
    RINGING("ringing"),
    ACTIVE("active"),
    ENDED("ended"),
    MISSED("missed"),
    DECLINED("declined"),
    FAILED("failed"),
    ;

    val live: Boolean get() = this == RINGING || this == ACTIVE
    val over: Boolean get() = this == ENDED || this == MISSED || this == DECLINED || this == FAILED

    companion object {
        fun of(wire: String?): CallStatus? = entries.firstOrNull { it.wire == wire }
    }
}

/**
 * The call card's metadata (api service.ts `cardMetadata`, `metadata.type === "call"`),
 * read defensively like the web's `callCardMeta`: an older card lacks fields. It never
 * carries summary or transcript text (D16).
 */
data class CallCardMeta(
    val callId: String,
    val status: CallStatus,
    val startedBy: String?,
    val startedAt: String?,
    val endedAt: String?,
    val durationSec: Long?,
    /** Everyone who joined: the call members. */
    val participantIds: List<String>,
    /** Who is in the call now (null on a card written before the field existed). */
    val inCallIds: List<String>?,
    val transcriptionOffAt: String?,
    val hasSummary: Boolean,
    /** pending | available | off (null on an older card). */
    val transcript: String?,
)

/** A person of the conversation, as the call surfaces show them. */
data class CallPerson(val id: String, val name: String, val avatarUrl: String? = null, val agent: Boolean = false)

/** What decides whether a conversation can hold a call (web thread-calls.ts). */
data class CallableThread(val type: String, val hiddenFromList: Boolean, val people: List<CallPerson>)

/** The call running on a thread right now (for the Join bar and the Call control's label). */
data class LiveCall(val callId: String, val threadId: String, val status: CallStatus, val participantIds: List<String>)

/** A `kernel:call:{started,updated,ended}` event's data (service.ts `eventData`). */
data class CallEvent(
    val action: String,
    val callId: String,
    val threadId: String,
    val status: CallStatus,
    val startedBy: String?,
    val transcription: Boolean,
    val transcriptionOffAt: String?,
    val joinedIdentity: String?,
    val joinedAtMs: Long?,
) {
    /** The event says the call is over (ended, missed, declined, failed). */
    val over: Boolean get() = action == "ended" || status.over
}

/** The transcription state this device shows while in the call (web call-status.ts). */
enum class TranscriptionBadge { ON, OFF, OTHER_DEVICE }

object CallLogic {
    private fun JsonElement?.str(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

    private fun JsonElement?.strings(): List<String>? =
        (this as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }

    /** The card a message carries, or null when it is not a call card. */
    fun card(metadata: Map<String, JsonElement>?): CallCardMeta? {
        val m = metadata ?: return null
        if (m["type"].str() != "call") return null
        val callId = m["callId"].str() ?: return null
        return CallCardMeta(
            callId = callId,
            status = CallStatus.of(m["status"].str()) ?: CallStatus.ENDED,
            startedBy = m["startedBy"].str(),
            startedAt = m["startedAt"].str(),
            endedAt = m["endedAt"].str(),
            durationSec = (m["durationSec"] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull,
            participantIds = m["participantIds"].strings().orEmpty(),
            inCallIds = m["inCallIds"].strings(),
            transcriptionOffAt = m["transcriptionOffAt"].str(),
            hasSummary = (m["hasSummary"] as? JsonPrimitive)?.contentOrNull == "true",
            transcript = m["transcript"].str(),
        )
    }

    /** The other human members of a thread (the people a call can ring). */
    fun otherHumans(people: List<CallPerson>, me: String): List<CallPerson> = people.filter { !it.agent && it.id != me }

    /**
     * The thread can hold a call (the server's rule, api calls service `othersToCall`): a
     * conversation (`thread` or `agent_chat`) with another human, never a hidden anchor
     * thread. The server re-checks and answers 422.
     */
    fun canCall(thread: CallableThread, me: String): Boolean =
        thread.type in CALLABLE_TYPES && !thread.hiddenFromList && otherHumans(thread.people, me).isNotEmpty()

    /** Three or more humans: Call rings nobody, Ring… picks (D24). */
    fun isGroup(thread: CallableThread, me: String): Boolean = otherHumans(thread.people, me).size >= 2

    private val CALLABLE_TYPES = setOf("thread", "agent_chat")

    /** A `kernel:call` event (null for anything else, or an event without its ids). */
    fun event(action: String, data: JsonObject?): CallEvent? {
        val d = data ?: return null
        val callId = d["callId"].str() ?: return null
        val threadId = d["threadId"].str() ?: return null
        val status = if (action == "ended") CallStatus.ENDED else CallStatus.of(d["status"].str()) ?: return null
        return CallEvent(
            action = action,
            callId = callId,
            threadId = threadId,
            status = status,
            startedBy = d["startedBy"].str(),
            transcription = (d["transcription"] as? JsonPrimitive)?.contentOrNull != "false",
            transcriptionOffAt = d["transcriptionOffAt"].str(),
            joinedIdentity = d["joinedIdentity"].str(),
            joinedAtMs = (d["joinedAtMs"] as? JsonPrimitive)?.takeIf { !it.isString }?.contentOrNull?.toDoubleOrNull()?.toLong(),
        )
    }

    /**
     * The call running on [threadId]: the latest `kernel:call` event this app saw wins over
     * the card it updates; else the newest call card in the loaded messages (its status and
     * `inCallIds` are refreshed by the server on every join and leave).
     */
    fun liveCall(threadId: String, event: CallEvent?, latestCard: CallCardMeta?): LiveCall? {
        fun ids(card: CallCardMeta?): List<String> = card?.inCallIds ?: card?.participantIds.orEmpty()
        if (event != null) {
            if (!event.status.live || event.over) return null
            val sameCard = latestCard?.takeIf { it.callId == event.callId }
            val people = ids(sameCard).ifEmpty { listOfNotNull(event.startedBy) }
            return LiveCall(event.callId, threadId, event.status, people)
        }
        val card = latestCard ?: return null
        if (!card.status.live) return null
        return LiveCall(card.callId, threadId, card.status, ids(card))
    }

    /** "4:07", "1:02:09" (web formatCallDuration). */
    fun duration(totalSeconds: Long): String {
        val s = totalSeconds.coerceAtLeast(0)
        val h = s / 3600
        val m = (s % 3600) / 60
        val sec = (s % 60).toString().padStart(2, '0')
        return if (h > 0) "$h:${m.toString().padStart(2, '0')}:$sec" else "$m:$sec"
    }

    /** Seconds since [startedAt] on the server's clock ([offsetMs] added to this phone's), null when unknown. */
    fun elapsedSeconds(startedAt: String?, nowMs: Long, offsetMs: Long): Long? {
        val started = startedAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: return null
        return ((nowMs + offsetMs - started) / 1000).coerceAtLeast(0)
    }

    /**
     * The badge (web `transcriptionBadge`) from the engine's flag and recorder state: Off
     * too when this device's recorder stopped (refused, removed) or the microphone is not
     * allowed, since nothing of this device is transcribed then.
     */
    fun badge(transcription: Boolean, recorder: String, micGranted: Boolean = true): TranscriptionBadge = when {
        recorder == "other_device" -> TranscriptionBadge.OTHER_DEVICE
        !transcription || recorder == "transcription_off" || recorder == "stopped" || !micGranted -> TranscriptionBadge.OFF
        else -> TranscriptionBadge.ON
    }

    /** The server's own guest mark on a name (calls.guestSpeakerNamed, minted in English). */
    private val SERVER_GUEST_MARK = Regex("\\s\\(guest\\)$")

    /**
     * How every member sees a guest (M4): the name they typed, always marked as a guest, so
     * an outside person who types a colleague's name is never shown as that colleague.
     */
    fun guestName(typed: String, mark: (String) -> String): String =
        mark(typed.replace(SERVER_GUEST_MARK, "").trim().ifEmpty { "?" })

    /**
     * Another identity of this person joined after this device did (D32): the recorder
     * stops with "Transcribing on your other device". A late event about an older device
     * is not a takeover.
     */
    fun otherDeviceTookOver(myIdentity: String?, myJoinedAtMs: Long?, event: CallEvent): Boolean {
        val joined = event.joinedIdentity ?: return false
        if (myIdentity == null || joined == myIdentity) return false
        if (sh.liaison.calls.RoomTiles.userIdOf(joined) != sh.liaison.calls.RoomTiles.userIdOf(myIdentity)) return false
        val at = event.joinedAtMs ?: return false
        return at >= (myJoinedAtMs ?: Long.MAX_VALUE)
    }

    /** A `call_ring` frame of the socket (the core passes it through as an unknown frame). */
    fun ringFrame(raw: String): WsCallRingFrame? = decode(raw) { ContractJson.decodeFromString(WsCallRingFrame.serializer(), it) }

    fun ringCancelFrame(raw: String): WsCallRingCancelFrame? =
        decode(raw) { ContractJson.decodeFromString(WsCallRingCancelFrame.serializer(), it) }

    private fun <T> decode(raw: String, block: (String) -> T): T? = try {
        block(raw)
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }

    /**
     * A socket ring as the engine's push data (the same parse, server check and machine as
     * an FCM ring: one ring path, so the poll, the deadline and the cancel all apply).
     */
    fun pushData(frame: WsCallRingFrame, server: String): Map<String, String> = mapOf(
        "type" to "call_ring",
        "callId" to frame.callId,
        "threadId" to frame.threadId,
        "callerName" to frame.callerName,
        "expiresAt" to Instant.ofEpochMilli(frame.expiresAt).toString(),
        "server" to server,
    )

    /** The transcript's lines in time order across speakers (stable for equal times). */
    fun ordered(lines: List<GetCallTranscriptDataLinesItem>): List<GetCallTranscriptDataLinesItem> =
        lines.withIndex().sortedWith(
            compareBy<IndexedValue<GetCallTranscriptDataLinesItem>>(
                { runCatching { Instant.parse(it.value.at).toEpochMilli() }.getOrDefault(Long.MAX_VALUE) },
                { it.value.offsetMs },
                { it.index },
            ),
        ).map { it.value }
}
