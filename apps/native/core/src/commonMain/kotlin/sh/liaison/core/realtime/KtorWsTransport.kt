// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpTimeoutConfig
import io.ktor.client.plugins.timeout
import io.ktor.client.request.header
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readText
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * [WsTransport] over Ktor's WebSockets plugin. The [client] must install
 * `WebSockets` (its engine: Darwin on iOS, OkHttp on Android, cookies off): the
 * [sh.liaison.core.api.LiaisonApi] client does ([sh.liaison.core.api.LiaisonApi.webSocketTransport]).
 * Every upgrade carries [headers] (the native headers, a fresh trace id each time). The
 * application-level ping/pong is [RealtimeClient]'s, so the plugin's own ping stays off,
 * and the socket has no request or idle timeout of its own.
 */
class KtorWsTransport(
    private val client: HttpClient,
    private val headers: () -> Map<String, String> = { emptyMap() },
) : WsTransport {
    override suspend fun connect(url: String): WsConnection =
        KtorWsConnection(
            client.webSocketSession(url) {
                for ((name, value) in headers()) header(name, value)
                timeout {
                    requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                    socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                }
            },
        )
}

private class KtorWsConnection(private val session: DefaultClientWebSocketSession) : WsConnection {
    private val channel = Channel<WsIncoming>(Channel.UNLIMITED)
    override val incoming: ReceiveChannel<WsIncoming> = channel

    init {
        // Not in the session's own scope: a closing session cancels its children, which
        // would drop the close code before it reaches the reader (the server's 4010 etc.).
        CoroutineScope(Dispatchers.Default).launch {
            try {
                for (frame in session.incoming) {
                    if (frame is Frame.Text) channel.send(WsIncoming.Text(frame.readText()))
                }
            } catch (_: Exception) {
                // The socket failed or closed (a CancellationException from the session's
                // channel included): report its close below.
            }
            val reason = withTimeoutOrNull(1_000) { runCatching { session.closeReason.await() }.getOrNull() }
            channel.send(WsIncoming.Closed(reason?.code?.toInt() ?: 1006, reason?.message))
            channel.close()
        }
    }

    override suspend fun send(text: String) {
        session.send(Frame.Text(text))
    }

    override suspend fun close(code: Int) {
        session.close(CloseReason(code.toShort(), ""))
    }
}
