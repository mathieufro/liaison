// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Why a message from the host page was dropped (counted in [AppHostMetrics.dropped]). */
enum class DropReason(val wire: String) {
    /** Over [FrameGate.MAX_MESSAGE_CHARS]. */
    OVERSIZED("oversized"),

    /** Not the host page's envelope, or a frame message that does not parse with the protocol. */
    OUT_OF_SCHEMA("out-of-schema"),

    /** More than [FrameGate.MAX_CALLS_PER_SECOND] calls in one second. */
    RATE_LIMITED("rate-limited"),

    /** A call id this frame already used. */
    DUPLICATE_ID("duplicate-id"),

    /** Dropped by the host page itself: a post from anything but the frame (a nested iframe, the page). */
    FORGED_SOURCE("forged-source"),

    /** Reported by the host page with a reason it names; counted, never trusted. */
    PAGE_REPORTED("page-reported"),
}

/** What the gate let through. */
sealed interface GateVerdict {
    data class Pass(val message: FrameMessage) : GateVerdict

    /** The host page opened its channel (the first post); nothing to answer. */
    data object Hello : GateVerdict

    /** The page's answer to the session's `flush` [id]: every post it made before has arrived. */
    data class Flushed(val id: Long) : GateVerdict

    data class Drop(val reason: DropReason) : GateVerdict
}

/**
 * Rule 2 of the 4.7.2 guard, on the native side: every post the host page relays is checked
 * again here, whatever the page already checked. One gate per frame.
 *
 * - a post larger than 8 MB (as UTF-16 chars, what the web view hands over) is dropped unread;
 * - it must be the page's envelope (`{"t":"frame","m":{...}}`, `{"t":"legacy","m":"..."}`,
 *   `{"t":"dropped","reason":"..."}`, `{"t":"hello"}` or `{"t":"flushed","id":<n>}`), and a
 *   frame message must parse with [FrameProtocol];
 * - at most 200 posts of any kind per rolling second (`ready`, heights, the page's `dropped`
 *   reports included), and within those at most 50 calls (calls, legacy messages,
 *   `subscribe`, followed links) per rolling second; later ones are dropped, never queued;
 * - a call id is used once (the frame runtime counts up; a reused id is dropped).
 */
class FrameGate(private val clock: () -> Long) {
    private val seenIds = HashSet<Long>()
    private val callTimes = ArrayDeque<Long>()
    private val messageTimes = ArrayDeque<Long>()
    private val counts = HashMap<DropReason, Int>()

    /** Dropped posts so far, by reason. */
    val dropped: Map<DropReason, Int> get() = counts.toMap()

    fun admit(raw: String): GateVerdict {
        if (raw.length > MAX_MESSAGE_CHARS) return drop(DropReason.OVERSIZED)
        if (!within(messageTimes, MAX_MESSAGES_PER_SECOND)) return drop(DropReason.RATE_LIMITED)
        val envelope = runCatching { FrameProtocol.json.parseToJsonElement(raw) }.getOrNull() as? JsonObject
            ?: return drop(DropReason.OUT_OF_SCHEMA)
        val type = (envelope["t"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val message: FrameMessage = when (type) {
            "hello" -> return GateVerdict.Hello
            "flushed" -> return (envelope["id"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toLongOrNull()
                ?.let { GateVerdict.Flushed(it) } ?: drop(DropReason.OUT_OF_SCHEMA)
            "dropped" -> {
                val reason = (envelope["reason"] as? JsonPrimitive)?.content
                return drop(if (reason == DropReason.FORGED_SOURCE.wire) DropReason.FORGED_SOURCE else DropReason.PAGE_REPORTED)
            }
            "frame" -> envelope["m"]?.let(FrameProtocol::parse)
            "legacy" -> (envelope["m"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.let(FrameProtocol::parseLegacy)
            else -> null
        } ?: return drop(DropReason.OUT_OF_SCHEMA)

        val callId = when (message) {
            is FrameMessage.Call -> message.id
            is FrameMessage.Unsupported -> message.id
            else -> null
        }
        if (callId != null || message is FrameMessage.Legacy || message is FrameMessage.Subscribe) {
            val now = clock()
            prune(callTimes, now)
            if (callTimes.size >= MAX_CALLS_PER_SECOND) return drop(DropReason.RATE_LIMITED)
            if (callId != null) {
                if (callId in seenIds) return drop(DropReason.DUPLICATE_ID)
                if (seenIds.size >= MAX_TRACKED_IDS) return drop(DropReason.RATE_LIMITED)
                seenIds += callId
            }
            callTimes.addLast(now)
        }
        return GateVerdict.Pass(message)
    }

    /**
     * A link the frame followed (the web view saw the navigation, the page relayed nothing):
     * counted in the calls budget like a call. False (and counted as dropped) over the limit.
     */
    fun admitLinkFollow(): Boolean {
        if (!within(callTimes, MAX_CALLS_PER_SECOND)) {
            drop(DropReason.RATE_LIMITED)
            return false
        }
        return true
    }

    /** A drop the session decided (a `ready` after init, a subscription over the cap). */
    fun noteDropped(reason: DropReason) {
        drop(reason)
    }

    private fun prune(times: ArrayDeque<Long>, now: Long) {
        while (times.isNotEmpty() && now - times.first() >= 1_000) times.removeFirst()
    }

    /** Records one event in [times]; false when [limit] were already seen in the last second. */
    private fun within(times: ArrayDeque<Long>, limit: Int): Boolean {
        val now = clock()
        prune(times, now)
        if (times.size >= limit) return false
        times.addLast(now)
        return true
    }

    private fun drop(reason: DropReason): GateVerdict {
        counts[reason] = (counts[reason] ?: 0) + 1
        return GateVerdict.Drop(reason)
    }

    companion object {
        /** 8 MB of text: a larger post is not read. */
        const val MAX_MESSAGE_CHARS: Int = 8 * 1024 * 1024
        const val MAX_CALLS_PER_SECOND: Int = 50

        /** Every post of the page, whatever its kind. */
        const val MAX_MESSAGES_PER_SECOND: Int = 200

        /** A frame making more calls than this in its life is not a well-behaved app. */
        const val MAX_TRACKED_IDS: Int = 100_000
    }
}
