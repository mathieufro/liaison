// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import kotlin.coroutines.cancellation.CancellationException
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.AnswerMailboxPlaintextRequestRequest
import sh.liaison.core.contract.AnswerMailboxSearchRequestRequest
import sh.liaison.core.contract.ClaimMailboxClientJobRequest
import sh.liaison.core.contract.CompleteMailboxClientJobRequest
import sh.liaison.core.contract.CompleteMailboxClientJobRequestStatus
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.CreateAgentDmRequest
import sh.liaison.core.contract.ListMailboxClientJobsDataItem
import sh.liaison.core.contract.RunMailboxJobTurnRequest
import sh.liaison.core.contract.WsClientFrameStatus
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailMessage
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mailbox.crypto.LedgerMeta
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.OpenedMessage
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.mailbox.search.ClientSearchRequest
import sh.liaison.core.mailbox.search.IndexSyncStop
import sh.liaison.core.mailbox.search.MailboxIndexSync
import sh.liaison.core.mailbox.search.MailboxSearchIndex
import sh.liaison.core.mailbox.search.answerClientSearch
import sh.liaison.core.realtime.RealtimeEvent

/**
 * Where the phone runs mailbox client jobs and answers its own job turns' reads:
 * the phone's MailboxAgentHost + MailboxJobsHost (web), on one confined
 * dispatcher.
 *
 * It RUNS only while the mailbox is unlocked AND the app is in the foreground
 * ([setForeground]). Lock or background cancels the drain in flight (its lease
 * then lapses on the server and the job comes back, never half-posted), ends
 * every open turn scope (dropping the plaintext it held), and asserts LOCKED on
 * the socket. Unlock in the foreground resumes: an immediate drain, then the 60 s
 * poll, plus an immediate drain on each `kernel/mailbox_jobs:pending` wake.
 *
 * What it answers, as the web's mailbox-agent-runtime.ts:
 *  - the decrypt and search requests of the turns THIS app started (a job's
 *    turn), as the turn's owner, with the web responder's checks and caps
 *    ([AgentPlaintextResponder]);
 *  - while unlocked in the foreground, those of a turn another app of this
 *    person started (the phone's own chat, another device), with the request's
 *    answer token ([otherAppResponder]): the same switch, lock and caps, never a
 *    conversion; locked, it stays silent as the web does. A request from an MCP
 *    client (`origin: "mcp"`) is left to the web and desktop apps.
 *
 * Reads: a job's own opened messages first, then any id by the owner-scoped
 * sealed listing (`sync-cursor?ids=`), opened here; an id that does not come
 * back or does not open is reported undecryptable. Searches: an in-memory index
 * built from the sealed walk while unlocked in the foreground (never persisted,
 * dropped at lock). Attachments: [AgentAttachmentOpener], all or nothing.
 */
@OptIn(ExperimentalCoroutinesApi::class, ExperimentalUuidApi::class)
class MailboxAgentRuntime(
    private val api: LiaisonApi,
    private val mail: MailClient,
    private val mailbox: MailboxController,
    private val access: AgentMailAccess,
    private val sendStatus: (WsClientFrameStatus) -> Boolean,
    private val scope: CoroutineScope,
    private val now: () -> Long,
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default.limitedParallelism(1),
    private val mintNonce: () -> String = { Uuid.random().toString() },
) {
    /** One id per process: names a lease holder, never an identity. */
    private val sessionId = "app-${mintNonce()}"
    private val session = AgentTurnSession(now, mintNonce)

    /** The turns this app opened (tests open one as a job turn would). */
    internal val turnSession: AgentTurnSession get() = session

    private val _jobs = MutableStateFlow<List<ClientJob>>(emptyList())

    /** The queue as last listed (pending, claimed, failed, expired). */
    val jobs: StateFlow<List<ClientJob>> = _jobs.asStateFlow()

    private val _running = MutableStateFlow<String?>(null)

    /** The job this phone is running now, or null. */
    val running: StateFlow<String?> = _running.asStateFlow()

    private val _active = MutableStateFlow(false)

    /** True while this phone runs jobs (unlocked, in the foreground). */
    val active: StateFlow<Boolean> = _active.asStateFlow()

    private var foreground = false
    private var pollJob: Job? = null
    private var refreshJob: Job? = null
    private var started = false

    /** Set by [stop], for good: nothing launches, asserts or answers after it (MSEC2-3). */
    @kotlin.concurrent.Volatile
    private var stopped = false

    /** The lock-state collector [start] launched; [stop] cancels it. */
    @kotlin.concurrent.Volatile
    private var collector: Job? = null

    /** The ledger's authoritative check ran in this unlocked period. */
    private var ledgerChecked = false

    /** The search index of this unlocked session: memory only, dropped at lock. */
    private val searchIndex = MailboxSearchIndex()
    private val indexSync = MailboxIndexSync(
        index = searchIndex,
        fetchPage = { cursor, limit -> mail.sealedPage(cursor, limit) },
        open = { sealed -> mailbox.session.openMessage(sealed) },
    )

    private val attachmentOpener = AgentAttachmentOpener(
        isUnlocked = { mailbox.session.isUnlocked() },
        fetchMetadata = { mail.fileMetadata(it) },
        fetchStored = { mail.fileBytes(it) },
        openSealed = { mailbox.session.openAttachment(it).bytes },
    )

    /** A wake (the server enqueued a job) cuts the poll's wait short; conflated. */
    private val wakes = Channel<Unit>(Channel.CONFLATED)

    private val responder = AgentPlaintextResponder(
        AgentPlaintextResponder.Deps(
            isOpenTurn = session::isOpenTurn,
            isUnlocked = { mailbox.session.isUnlocked() },
            isIdInTurnScope = session::isIdInTurnScope,
            agentMailAccessEnabled = access::enabled,
            // The job's own opened messages first; the rest by id from the sealed listing.
            openMessages = openMessagesForTurn(session) { openByIds(it) },
            post = ::postPlaintext,
            openAttachments = attachmentOpener::open,
            now = now,
        ),
    )

    /**
     * Gap (c): turns another app of this person started (mailbox-agent-runtime.ts
     * `otherAppResponder`). It serves reads as the turn's own app would, under the
     * same switch, lock and caps, answers with the request's token, and never
     * confirms a conversion (no `confirmDisclosure`, and [AgentPlaintextResponder]
     * refuses `mail.convert` up front when answering with a token).
     */
    private val otherAppResponder = AgentPlaintextResponder(
        AgentPlaintextResponder.Deps(
            answerWithToken = true,
            isOpenTurn = { true },
            isUnlocked = { mailbox.session.isUnlocked() },
            isIdInTurnScope = { _, _ -> true },
            agentMailAccessEnabled = access::enabled,
            openMessages = { ids, _ -> openByIds(ids) },
            post = ::postPlaintext,
            openAttachments = attachmentOpener::open,
            now = now,
        ),
    )

    private suspend fun postPlaintext(requestId: String, body: JsonObject) {
        api.answerMailboxPlaintextRequest(requestId, ContractJson.decodeFromJsonElement(AnswerMailboxPlaintextRequestRequest.serializer(), body))
    }

    private val transport = JobTurnTransport(
        createThread = { api.createAgentDm(CreateAgentDmRequest()).id },
        run = { threadId, prompt, turnNonce -> api.runMailboxJobTurn(RunMailboxJobTurnRequest(content = prompt, threadId = threadId, turnNonce = turnNonce)) },
        follow = { turnId -> api.followAgentTurn(turnId) },
    )

    private val drainer = ClientJobDrainer(
        ClientJobDrainer.Deps(
            api = object : ClientJobsApi {
                override suspend fun list(): List<ClientJob> = api.listMailboxClientJobs().map(::toJob)

                override suspend fun claim(jobId: String, sessionId: String): ClientJob =
                    api.claimMailboxClientJob(jobId, ClaimMailboxClientJobRequest(sessionId)).let {
                        ClientJob(it.id, it.kind, it.status.wire, it.payload, it.leaseExpiresAt)
                    }

                override suspend fun complete(jobId: String, sessionId: String, status: String, resultCiphertext: String?) {
                    val wire = if (status == ClientJob.DONE) CompleteMailboxClientJobRequestStatus.DONE else CompleteMailboxClientJobRequestStatus.FAILED
                    api.completeMailboxClientJob(jobId, CompleteMailboxClientJobRequest(resultCiphertext = resultCiphertext, sessionId = sessionId, status = wire))
                }
            },
            sessionId = sessionId,
            isRunnable = ::runnable,
            openMessages = ::openJobMessages,
            runAgentTurn = ::runJobTurn,
            // D7 under `client-job:<jobId>`: the server stores a blob only this keyring opens.
            sealResult = { jobId, text -> mailbox.session.sealIndexShard("client-job:$jobId", text) },
            mintNonce = mintNonce,
            now = now,
            onJobsChanged = { _jobs.value = it },
            onRunning = { _running.value = it },
        ),
    )

    private fun runnable(): Boolean = !stopped && foreground && mailbox.session.isUnlocked()

    /** Starts following the lock state. Call once, after the mailbox controller exists. */
    fun start() {
        if (started || stopped) return
        started = true
        collector = scope.launch(dispatcher) {
            mailbox.session.unlocked.collect { reconcile() }
        }
    }

    /** The app moved to (true) or left (false) the foreground. */
    fun setForeground(value: Boolean) {
        if (stopped) return
        scope.launch(dispatcher) {
            foreground = value
            reconcile()
        }
    }

    /** The socket (re)opened: it carries no assertion until this one. */
    fun onSocketOpened() {
        if (stopped) return
        scope.launch(dispatcher) { sendStatusFrame() }
    }

    /** Routes one realtime event: decrypt/search requests, the jobs wake, the switch relay. */
    fun onRealtimeEvent(event: RealtimeEvent) {
        if (stopped) return
        when (event) {
            is RealtimeEvent.AgentStream -> if (event.action == DECRYPT_ACTION || event.action == SEARCH_ACTION) {
                scope.launch(dispatcher) { handleAgentStream(event.action, event.data) }
            }
            is RealtimeEvent.Event -> {
                val p = event.payload
                if (p.app == ClientJobDrainer.WAKE_APP && p.entity == ClientJobDrainer.WAKE_ENTITY && p.action == ClientJobDrainer.WAKE_ACTION) {
                    wakes.trySend(Unit)
                }
                val data = p.data as? JsonObject
                if (data != null && (data["kind"] as? JsonPrimitive)?.content == "agent_mail_access") {
                    scope.launch(dispatcher) { applyAccess(data) }
                }
            }
            else -> Unit
        }
    }

    /**
     * Sign-out, server switch: stop everything, for good, and assert LOCKED.
     * Callable from any thread: the flag and the collector's cancel happen here,
     * the rest on the runtime's own dispatcher, where every reconcile already
     * queued now finds [stopped] and launches nothing (MSEC2-3).
     */
    fun stop() {
        stopped = true
        collector?.cancel()
        collector = null
        sendStatus(WsClientFrameStatus(keyIds = emptyList(), scope = "mailbox", turns = emptyList(), unlocked = false))
        scope.launch(dispatcher) {
            foreground = false
            pollJob?.cancel()
            pollJob = null
            refreshJob?.cancel()
            refreshJob = null
            session.reset()
            responder.reset()
            otherAppResponder.reset()
            indexSync.reset()
            _active.value = false
            _running.value = null
        }
    }

    private suspend fun reconcile() {
        if (stopped) return
        // A lock, in front or in the background: the plaintext held for the agent
        // (turn scopes, the search index) goes with the keys, whatever else changes.
        if (!mailbox.session.isUnlocked()) dropUnlockedState()
        val run = runnable()
        if (run == _active.value && (pollJob?.isActive == true) == run) {
            sendStatusFrame()
            return
        }
        _active.value = run
        if (run) {
            syncAccess()
            // A stop() while the switch was being read: launch nothing.
            if (stopped) return
            pollJob = scope.launch(dispatcher) {
                while (isActive && runnable()) {
                    drainNow()
                    // The search index walks a few pages per round; while it is still
                    // building, the next round starts at once (a drain check between).
                    val building = indexNow() == IndexSyncStop.BUDGET
                    if (!building) withTimeoutOrNull(ClientJobDrainer.DRAIN_POLL_INTERVAL_MS) { wakes.receive() }
                }
            }
            refreshJob = scope.launch(dispatcher) {
                while (isActive && !stopped) {
                    delay(STATUS_REFRESH_MS)
                    if (mailbox.session.isUnlocked() || session.openTurnCount() > 0) sendStatusFrame()
                    syncAccess()
                }
            }
        } else {
            // Paused: the drain in flight is cancelled (its lease lapses, the job comes
            // back), every turn scope and the plaintext it held is dropped.
            pollJob?.cancel()
            pollJob = null
            refreshJob?.cancel()
            refreshJob = null
            session.reset()
            _running.value = null
            // Still list the queue while locked, for the pending row.
            if (foreground) refreshListing()
        }
        sendStatusFrame()
    }

    private suspend fun drainNow() {
        try {
            drainer.drainOnce()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A drain that could not run is retried on the next poll or wake.
        }
    }

    private suspend fun refreshListing() {
        try {
            _jobs.value = api.listMailboxClientJobs().map(::toJob)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            // The row keeps the last listing.
        }
    }

    /** The lock's cleanup: every turn scope, the responders' counters, the search index. */
    private fun dropUnlockedState() {
        session.reset()
        responder.reset()
        otherAppResponder.reset()
        // The index holds the mailbox's words: it goes with the keys.
        indexSync.reset()
        ledgerChecked = false
    }

    /** One round of the index walk, then (once per unlocked period) the ledger's authoritative check. */
    internal suspend fun indexNow(): IndexSyncStop? {
        val stop = try {
            indexSync.step(INDEX_PAGES_PER_ROUND)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline or refused: the walk resumes from its cursor next round.
            return null
        }
        if (stop == IndexSyncStop.CAUGHT_UP && !ledgerChecked && mailbox.session.isUnlocked()) {
            ledgerChecked = true
            checkLedger()
        }
        return stop
    }

    /**
     * MSEC2-4: the ledger against the server, authoritatively, by id. Only while
     * every personal mailbox of the person is private and ready: a mailbox moved
     * to the managed mode no longer lists its rows as sealed, and that must not
     * read as a deletion.
     */
    private suspend fun checkLedger() {
        val accounts = try {
            mail.accounts()
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            ledgerChecked = false
            return
        }
        val personal = accounts.filter { it.personal }
        if (personal.isEmpty() || personal.any { it.encryptionState != "ready" }) return
        mailbox.verifyLedgerAgainstServer { ids -> mail.sealedByIds(ids).mapNotNull { (id, row) -> row.sealed?.let { id to it } }.toMap() }
    }

    /**
     * Gap (a), MailboxAgentHost `openMessages`: rows by id from the owner-scoped
     * sealed listing, opened here. A row that does not come back (not this
     * person's, unsealed, gone) or does not open is left out, so the responder
     * reports it undecryptable.
     */
    private suspend fun openByIds(ids: List<String>): List<OpenedMessage> {
        if (ids.isEmpty() || !mailbox.session.isUnlocked()) return emptyList()
        val fetched = try {
            mail.sealedByIds(ids)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            return emptyList()
        }
        val opened = mutableListOf<OpenedMessage>()
        for (id in ids) {
            val sealed = fetched[id]?.sealed ?: continue
            if (sealed.id != id) continue
            try {
                opened += mailbox.session.openMessage(sealed)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Undecryptable: does not open under this keyring, or the mailbox locked.
            }
        }
        return opened
    }

    private fun sendStatusFrame() {
        if (stopped) return
        val unlocked = mailbox.session.isUnlocked() && foreground
        sendStatus(
            WsClientFrameStatus(
                // A locked (or backgrounded) assertion carries no key ids.
                keyIds = if (unlocked) mailbox.activeKeyIds().map { it.toLong() } else emptyList(),
                scope = "mailbox",
                turns = session.openTurnNonces(),
                unlocked = unlocked,
            ),
        )
    }

    /** agent-turn-runner.ts: open the scope with the job's plaintext, submit, always close it. */
    private suspend fun runJobTurn(request: AgentTurnRequest): String {
        val turnNonce = session.begin(allowedIds = request.messageIds, preOpened = request.plaintext)
        sendStatusFrame()
        try {
            return transport.submit(request.prompt, turnNonce)
        } finally {
            // An open scope is standing permission to decrypt those ids.
            session.end(turnNonce)
            sendStatusFrame()
        }
    }

    /**
     * MailboxJobsHost `openMessages`: the job's conversation, its named messages,
     * opened here. Every named row must be sealed to this keyring: a row the
     * server holds in the clear (or with a seal this device cannot open) fails the
     * whole job, exactly as the web's `openSealedMessage` does (MSEC2-1). The
     * server's plaintext fields are never presented as the person's mail.
     */
    internal suspend fun openJobMessages(job: ClientJob): List<OpenedMessage> {
        val conversationId = (job.payload["conversationId"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val wanted = job.messageIds().toSet()
        if (conversationId == null || wanted.isEmpty()) return emptyList()
        val conversation = mail.conversation(conversationId)
        val named = conversation.messages.filter { it.id in wanted }
        // MSEC2-4: the job's rows pass the downgrade checks (and join the ledger).
        verifyJobRows(conversation.row.accountId, named)
        val opened = mutableListOf<OpenedMessage>()
        for (m in named) {
            val sealed = m.sealed ?: throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "a message of this job is not sealed to this mailbox")
            opened += mailbox.session.openMessage(sealed)
        }
        return opened
    }

    /** web `sealedRowsForDowngradeCheck` over a job's rows: a personal private mailbox only. */
    private suspend fun verifyJobRows(accountId: String, messages: List<MailMessage>) {
        val account = try {
            mail.accounts().firstOrNull { it.id == accountId }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        } ?: return
        if (!account.personal || account.encryptionState != "ready") return
        val rows = messages.map { m ->
            m.sealed ?: SealedMessagePayload(id = m.id, encVersion = if (m.isSealed) 1 else 0, encKeyId = 0, contentKeyWrapped = "", contentKeyEpk = "")
        }
        mailbox.verify(rows, messages.associate { it.id to LedgerMeta(it.externalMessageId ?: "", it.sentAt ?: "") })
    }

    internal suspend fun handleAgentStream(action: String, data: JsonObject) {
        fun str(key: String) = (data[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val requestId = str("requestId") ?: return
        val turnNonce = str("turnNonce") ?: return
        // An MCP client's request: the web and desktop apps answer those.
        if (str("origin") == "mcp") return
        val ownTurn = session.isOpenTurn(turnNonce)
        val answerToken = str("answerToken")
        // Another app's turn: answered with its token while unlocked in the foreground;
        // otherwise silent (the server does not count a locked app as one that can answer).
        if (!ownTurn && (answerToken == null || !runnable())) return
        if (action == SEARCH_ACTION) {
            handleSearch(data, requestId, turnNonce, ownTurn, answerToken)
            return
        }
        val kind = str("requestKind") ?: return
        val ids = (data["messageIds"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
        val request = AgentDecryptRequest(
            requestId = requestId,
            turnNonce = turnNonce,
            requestKind = kind,
            messageIds = ids,
            purpose = str("purpose") ?: "",
            expiresAt = str("expiresAt") ?: "",
            disclosure = str("disclosure"),
            answerToken = str("answerToken"),
        )
        try {
            (if (ownTurn) responder else otherAppResponder).handle(request)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The responder posts its own refusals; the turn's wait runs out otherwise.
        }
    }

    /** mailbox-agent-runtime.ts `handleSearch`: ids from the phone's own index, never text. */
    private suspend fun handleSearch(data: JsonObject, requestId: String, turnNonce: String, ownTurn: Boolean, answerToken: String?) {
        suspend fun post(ids: List<String>, complete: Boolean) {
            api.answerMailboxSearchRequest(
                requestId,
                if (ownTurn) {
                    AnswerMailboxSearchRequestRequest(indexComplete = complete, messageIds = ids, turnNonce = turnNonce, turnOwner = true)
                } else {
                    AnswerMailboxSearchRequestRequest(answerToken = answerToken, indexComplete = complete, messageIds = ids)
                },
            )
        }
        try {
            if (!mailbox.session.isUnlocked()) {
                // Answered, not ignored: the turn learns now that this app cannot search.
                post(emptyList(), false)
                return
            }
            val filters = data["filters"] as? JsonObject
            val accountIds = (filters?.get("accountIds") as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            val limit = (data["limit"] as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.let { kotlin.math.floor(it).toInt() }
            val query = (data["query"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: ""
            val answer = try {
                answerClientSearch(
                    index = searchIndex,
                    isUnlocked = { mailbox.session.isUnlocked() },
                    turnNonce = { turnNonce },
                    indexComplete = indexSync::indexComplete,
                    request = ClientSearchRequest(requestId, turnNonce, query, accountIds, limit),
                    post = { _, a -> post(a.messageIds, a.indexComplete) },
                )
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                post(emptyList(), false)
                return
            }
            // The ids this turn's own result named are now in scope for it, nothing wider.
            if (ownTurn) session.addIds(turnNonce, answer.messageIds)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The turn falls back on its own budget.
        }
    }

    private suspend fun syncAccess() {
        val record = try {
            api.getUserPreferences().agentMailAccess
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            return
        } ?: return
        access.applyRemote(record.enabled, record.at, record.mac, mailbox.session.unlockedUserId(), macOrNull())
    }

    private suspend fun applyAccess(data: JsonObject) {
        access.applyRemote(
            (data["enabled"] as? JsonPrimitive)?.booleanOrNull,
            (data["at"] as? JsonPrimitive)?.longOrNull,
            (data["mac"] as? JsonPrimitive)?.takeIf { it.isString }?.content,
            mailbox.session.unlockedUserId(),
            macOrNull(),
        )
    }

    private fun macOrNull(): (suspend (List<String>) -> List<String>)? =
        if (mailbox.session.isUnlocked()) { statements -> mailbox.session.ledgerMac(statements) } else null

    companion object {
        const val DECRYPT_ACTION = "mailbox_decrypt_request"
        const val SEARCH_ACTION = "mailbox_search_request"

        /** The server holds an assertion 90 s; re-asserting at 45 s keeps it fresh. */
        const val STATUS_REFRESH_MS = 45_000L

        /** Index pages walked between two drain checks. */
        const val INDEX_PAGES_PER_ROUND = 5

        internal fun toJob(item: ListMailboxClientJobsDataItem): ClientJob =
            ClientJob(item.id, item.kind, item.status.wire, item.payload, item.leaseExpiresAt)
    }
}
