// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.WsServerFrame
import sh.liaison.core.contract.WsServerFrameEvent
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.contract.WsServerFrameNotify
import sh.liaison.core.contract.WsServerFramePong
import sh.liaison.core.contract.WsServerFramePresenceSync
import sh.liaison.core.contract.WsServerFrameSync
import sh.liaison.core.contract.WsServerFrameVisibilityInvalidate

/** What the socket delivers to the app, decoded. Pongs never reach it. */
sealed interface RealtimeEvent {
    /** An `event` frame: `<app>:<entity>:<action>`, thread- and scope-filtered by the server. */
    data class Event(val eventId: Long?, val payload: WsServerFrameEventPayload) : RealtimeEvent {
        val type: String get() = "${payload.app}:${payload.entity}:${payload.action}"
    }

    /** An `event` frame of entity `agent_stream` (chat streaming), for [AgentStreamReducer]. */
    data class AgentStream(val eventId: Long?, val action: String, val data: JsonObject) : RealtimeEvent

    data class PresenceSync(val users: Map<String, String>) : RealtimeEvent

    /** The server cannot replay what was missed: refetch state over REST. */
    data object ResyncRequired : RealtimeEvent

    data class VisibilityInvalidate(val threadIds: List<String>) : RealtimeEvent

    data class Notify(val frame: WsServerFrameNotify) : RealtimeEvent

    /** A known frame the mobile app has no use for (the desktop node's frames). */
    data class Other(val frame: WsServerFrame) : RealtimeEvent

    /** A frame this build does not understand: passed through, never a crash. */
    data class Unknown(val type: String?, val raw: String) : RealtimeEvent
}

private val KNOWN_FRAME_TYPES = setOf(
    "event", "pong", "presence_sync", "sync", "visibility:invalidate", "notify",
    "node_job_offer", "node_session_command", "node_session_full_output",
    "node_folder_request", "node_import_request",
)

/** Decodes one text frame. Null only for a pong (the heartbeat consumes it). */
internal fun decodeServerFrame(text: String): RealtimeEvent? {
    val obj = try {
        ContractJson.parseToJsonElement(text).jsonObject
    } catch (_: SerializationException) {
        return RealtimeEvent.Unknown(null, text)
    } catch (_: IllegalArgumentException) {
        return RealtimeEvent.Unknown(null, text)
    }
    val type = (obj["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    if (type == null || type !in KNOWN_FRAME_TYPES) return RealtimeEvent.Unknown(type, text)
    val frame = try {
        ContractJson.decodeFromJsonElement(WsServerFrame.serializer(), obj)
    } catch (_: SerializationException) {
        return RealtimeEvent.Unknown(type, text)
    } catch (_: IllegalArgumentException) {
        return RealtimeEvent.Unknown(type, text)
    }
    return when (frame) {
        is WsServerFramePong -> null
        is WsServerFrameSync -> RealtimeEvent.ResyncRequired
        is WsServerFramePresenceSync -> RealtimeEvent.PresenceSync(frame.users)
        is WsServerFrameVisibilityInvalidate -> RealtimeEvent.VisibilityInvalidate(frame.threadIds)
        is WsServerFrameNotify -> RealtimeEvent.Notify(frame)
        is WsServerFrameEvent -> {
            val data = frame.payload.data as? JsonObject
            if (frame.payload.entity == "agent_stream" && data != null) {
                RealtimeEvent.AgentStream(frame.eventId, frame.payload.action, data)
            } else {
                RealtimeEvent.Event(frame.eventId, frame.payload)
            }
        }
        else -> RealtimeEvent.Other(frame)
    }
}
