// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import kotlin.time.Clock
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxJobs
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.realtime.RealtimeSession

/**
 * For Swift: the private mailbox's client jobs on this phone ([MailboxAgentRuntime], the
 * Android app's runtime), with the Kotlin scope Swift cannot build and the socket binding
 * Swift would otherwise have to collect. The app tells it the foreground state and the
 * realtime session; the runtime runs jobs only while the mailbox is unlocked and the app is
 * in front, as on Android. [stop] at a lock-for-good (sign-out, server switch, session end).
 */
class SwiftMailboxAgent(api: LiaisonApi, controller: MailboxController, store: SecureStore?, userId: String) {
    private val scope = MainScope()
    private var realtime: RealtimeSession? = null
    private var binding: Job? = null

    val runtime: MailboxAgentRuntime = MailboxAgentRuntime(
        api = api,
        mail = MailClient(api),
        mailbox = controller,
        access = AgentMailAccess(store, "mailbox.agentMailAccess|${api.server.origin}|$userId"),
        sendStatus = { frame -> realtime?.client?.sendMailboxStatus(frame) ?: false },
        scope = scope,
        now = { Clock.System.now().toEpochMilliseconds() },
    )

    init {
        runtime.start()
    }

    /** The socket the runtime hears and answers on (null: closed). */
    fun attach(session: RealtimeSession?) {
        binding?.cancel()
        binding = null
        realtime = session
        if (session == null) return
        binding = scope.launch {
            // Each (re)open of the socket carries no mailbox assertion until one is sent.
            launch { session.client.opened.collect { runtime.onSocketOpened() } }
            session.events.collect { runtime.onRealtimeEvent(it) }
        }
    }

    /** The app came to (true) or left (false) the foreground. */
    fun setForeground(foreground: Boolean) {
        runtime.setForeground(foreground)
    }

    /** What the jobs row shows now: waiting, failed, and whether this phone runs them. */
    fun jobs(): MailboxJobs = MailboxJobs.ofAgent(runtime.jobs.value, runtime.running.value, runtime.active.value)

    fun stop() {
        runtime.stop()
        binding?.cancel()
        binding = null
        realtime = null
        scope.cancel()
    }
}
