// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import io.ktor.utils.io.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** The entity changes a frame may watch (the realtime socket, filtered to the app's and kernel keys). */
fun interface EntityChangeSource {
    /** Starts delivering batches of change events for [keys]; the answer stops it. */
    fun subscribe(keys: List<String>, debounceMs: Long?, onEvents: (JsonArray) -> Unit): () -> Unit
}

/** What the host page posts the frame on its `ready` (web `init`), minus the bundle source. */
data class FrameInit(
    val exportName: String,
    val props: Map<String, JsonElement>,
    val locale: String,
    /** `light` or `dark`: the app's theme now (later ones go through [FrameSession.setAppearance]). */
    val theme: String?,
    /**
     * The system text size (Dynamic Type, Android font scale; 1.0 the default). The stylesheet
     * itself is the host page's, compiled in at build time: native never sends CSS.
     */
    val fontScale: Double,
    /** The host page's origin (an app that posts to it with a concrete target origin). */
    val hostOrigin: String,
    /** The path the frame is told (already limited to the app's own routes). */
    val path: String,
    /** Org and person, never a token (host API 1.3). */
    val context: JsonObject?,
    /** The contributions to the app's own slots the page draws (host API 1.6, [AddOnView.slots]). */
    val slots: JsonObject = JsonObject(emptyMap()),
)

/** Timings and counts of one frame, for the parity gate and the chrome's error view. */
class AppHostMetrics(val openedAt: Long) {
    var readyAt: Long? = null
        internal set
    var initAt: Long? = null
        internal set

    /** The first `height > 0` after `init`: the first render. */
    var firstRenderAt: Long? = null
        internal set
    var callsReceived: Int = 0
        internal set
    var callsAnswered: Int = 0
        internal set
    var frameErrors: Int = 0
        internal set
    var dropped: Map<DropReason, Int> = emptyMap()
        internal set

    /** The last content height the frame reported (0: nothing drawn yet). */
    var height: Double = 0.0
        internal set

    /** The view drew nothing, as it last said (`height.empty`); false until it says so. */
    var empty: Boolean = false
        internal set

    /** The bundle has no such view (the chrome's "missing view" notice). */
    var missingExport: Boolean = false
        internal set

    /** Why the bundle could not be loaded, when it could not. */
    var loadFailure: String? = null
        internal set

    /**
     * What the host answered to each call, in the order the answers went (the parity gate's
     * record). Replaced, never mutated: another thread may read it while the frame runs.
     */
    @kotlin.concurrent.Volatile
    var outcomes: List<CallOutcome> = emptyList()
        private set

    internal fun record(outcome: CallOutcome) {
        if (outcomes.size < MAX_OUTCOMES) outcomes = outcomes + outcome
    }

    /** The methods of the calls received and not answered yet (the parity gate names a hung one). */
    @kotlin.concurrent.Volatile
    var pending: List<String> = emptyList()
        private set

    internal fun began(method: String) {
        pending = pending + method
    }

    internal fun ended(method: String) {
        val at = pending.indexOf(method)
        if (at >= 0) pending = pending.filterIndexed { i, _ -> i != at }
    }

    val unansweredCalls: Int get() = callsReceived - callsAnswered

    private companion object {
        /** A flooding frame records no more than this (the gate reads the first answers). */
        const val MAX_OUTCOMES = 400
    }
}

/**
 * One host call and what the host did with it: [ok] answered with a value, else refused with
 * [reason] (`unsupported`, the refusal's message). [legacy]: sent over the JSON bridge, which
 * has no answer channel (ok means the host carried it out).
 */
data class CallOutcome(val method: String, val ok: Boolean, val reason: String? = null, val legacy: Boolean = false)

/** One open frame as the probe sees it: which app and view, and its live [metrics]. */
class FrameProbe(val app: String, val exportName: String, val path: String, val metrics: AppHostMetrics)

/**
 * Where each new frame announces itself. Nobody listens in a shipped app: only the add-on parity
 * gate's harness (a debug/test build's instrumented or UI test) sets [onOpened] to read every
 * view's timings, answers and counts.
 */
object AppHostProbe {
    @kotlin.concurrent.Volatile
    var onOpened: ((FrameProbe) -> Unit)? = null
}

/** What the chrome hears from a frame. */
interface FrameSessionListener {
    fun onReady() {}

    fun onFirstRender() {}

    fun onHeight(height: Double) {}

    /**
     * The view drew nothing for [FrameSession.EMPTY_SETTLE_MS] after it started, with no host
     * call left to answer ([empty] true: a screen of its own says so instead of a blank page),
     * or it drew something again ([empty] false).
     */
    fun onEmpty(empty: Boolean) {}

    fun onMissingExport() {}

    /** The bundle could not be loaded (offline, refused token): the chrome's error view. */
    fun onLoadFailed(message: String) {}

    fun onCloseRequested() {}

    /**
     * The frame showed another app's contribution to one of its own slots (an invoicing document's
     * Shipment tab): the phone opens it as a pushed screen (D30), once per anchor.
     */
    fun onSlotAnchor(anchor: SlotAnchor) {}

    /**
     * The record's discussion the frame shows now ([anchor]), or none any more (null): the
     * chrome offers a "Discussion" action that opens its thread ([EntityDiscussions.open]).
     * The latest visible anchor wins; its removal clears it.
     */
    fun onDiscussionAnchor(anchor: DiscussionAnchor?) {}
}

/** A discussion anchor the frame showed: the record [entityType] [entityId] of [app]. */
data class DiscussionAnchor(val app: String, val entityType: String, val entityId: String)

/** A slot anchor the frame showed: [app]'s contribution [contribution] to [slot], for [entityId]. */
data class SlotAnchor(val slot: String, val app: String, val contribution: String, val entityId: String) {
    /**
     * The slot names the server lists the contribution under (`GET /api/v1/slots/:slot`): the
     * frame names a nested slot `<host>.<slot>` (web `slotKey`), the registry `<host>.<slot>.tabs`
     * or `.panels`; any other name as it is.
     */
    val panelSlots: List<String>
        get() = if (slot.split('.').size == 2) listOf("$slot.tabs", "$slot.panels") else listOf(slot)
}

/**
 * One add-on frame on the device: everything between the host page's posts and the answers it
 * relays back, the same on both platforms. The platform hands every post of the host page to
 * [onPageMessage] and sends whatever [post] gives it to the page; it owns no rule of its own.
 *
 * Posts to the page are the envelope `{"t":"frame","m":<message for the frame>}`, or for the
 * bytes of a `fetchBlob` answer `{"t":"blob","id":<call id>,"type":<content type>,"b64":<base64>}`
 * (the page builds the Blob; bytes never cross as a string the frame reads).
 */
class FrameSession(
    private val frame: FrameApp,
    private val init: FrameInit,
    private val bundleSource: suspend () -> String,
    private val dispatcher: AppHostDispatcher,
    private val entityChanges: EntityChangeSource?,
    private val scope: CoroutineScope,
    private val clock: () -> Long,
    private val post: (String) -> Unit,
    private val listener: FrameSessionListener = object : FrameSessionListener {},
) {
    val metrics: AppHostMetrics = AppHostMetrics(clock())
    private val gate = FrameGate(clock)

    init {
        AppHostProbe.onOpened?.invoke(FrameProbe(frame.app, init.exportName, init.path, metrics))
        dispatcher.beforeLeaving = { flushPage() }
    }

    /** The `flush` posts waiting for the page's `flushed`, by id. */
    private val flushes = HashMap<Long, CompletableDeferred<Unit>>()
    private var flushIds = 0L

    /**
     * Returns once every post the page made before now has reached [onPageMessage]: a `flush` goes
     * to the host page, which answers `flushed` behind the posts already queued in it. A call that
     * opens another screen awaits it (`AppHostDispatcher.beforeLeaving`): on a phone that screen
     * covers the frame and closes it, and the frame's other calls posted in the same breath used to
     * arrive after the close and be lost (parity gate, iPhone fixture:calls, "openApprovals: no
     * answer recorded"). The frame closing, or no answer in [FLUSH_WAIT_MS], ends the wait.
     * True when the frame is still open.
     */
    private suspend fun flushPage(): Boolean {
        if (closed) return false
        val id = ++flushIds
        val flushed = CompletableDeferred<Unit>()
        flushes[id] = flushed
        try {
            post(buildJsonObject { put("t", "flush"); put("id", id) }.toString())
            withTimeoutOrNull(FLUSH_WAIT_MS) { flushed.await() }
        } finally {
            flushes.remove(id)
        }
        return !closed
    }

    private val subscriptions = HashMap<Long, () -> Unit>()
    private var initJob: Job? = null

    /** The host calls being answered (the platform's main thread adds and reads them). */
    private val callJobs = mutableListOf<Job>()

    /** `init` messages sent (the bundle source crosses the bridge at most [MAX_INIT_SENDS] times). */
    private var initSends = 0

    /** The frame's look now: the init's until [setAppearance] changes it. */
    private var theme = init.theme
    private var fontScale = init.fontScale

    /** Whether an `init` reached the page (later looks go as `appearance` messages). */
    private var initSent = false
    private var closed = false

    /** The slot anchors already opened (an anchor opens its contribution once, while it lives). */
    private val anchorsOpened = mutableSetOf<Long>()

    /** The discussion anchor offered now, by its frame id (one at a time: the latest visible). */
    private var discussionAnchor: Pair<Long, DiscussionAnchor>? = null

    /**
     * A visible slot anchor opens its contribution once: only a contribution to one
     * of this app's own slots (as the web page draws), for a record, at most [MAX_ANCHORS] live.
     * A discussion anchor is not drawn on the phone yet.
     */
    private fun anchor(message: FrameMessage.Anchor) {
        message.discussion?.let { return discussion(message.id, message.visible, it) }
        val target = message.slot ?: return
        if (!message.visible || message.id in anchorsOpened) return
        if (!target.slot.startsWith("${frame.app}.")) return
        val entityId = target.entityId?.takeIf { it.isNotBlank() } ?: return
        if (anchorsOpened.size >= MAX_ANCHORS) return
        anchorsOpened.add(message.id)
        listener.onSlotAnchor(SlotAnchor(target.slot, target.app, target.contribution, entityId))
    }

    /** A discussion anchor shown or hidden: the chrome's Discussion action follows the latest visible one. */
    private fun discussion(id: Long, visible: Boolean, target: FrameDiscussionTarget) {
        if (visible) {
            val anchor = DiscussionAnchor(frame.app, target.entityType, target.entityId)
            if (discussionAnchor?.second == anchor && discussionAnchor?.first == id) return
            discussionAnchor = id to anchor
            listener.onDiscussionAnchor(anchor)
        } else {
            clearDiscussion(id)
        }
    }

    private fun clearDiscussion(id: Long) {
        if (discussionAnchor?.first != id) return
        discussionAnchor = null
        listener.onDiscussionAnchor(null)
    }

    /** One post of the host page, as the web view handed it over. */
    fun onPageMessage(raw: String) {
        if (closed) return
        val verdict = gate.admit(raw)
        metrics.dropped = gate.dropped
        if (verdict is GateVerdict.Flushed) {
            flushes.remove(verdict.id)?.complete(Unit)
            return
        }
        val message = (verdict as? GateVerdict.Pass)?.message ?: return
        when (message) {
            FrameMessage.Ready -> onReady()
            FrameMessage.MissingExport -> {
                metrics.missingExport = true
                listener.onMissingExport()
            }
            is FrameMessage.Unsupported -> {
                metrics.callsReceived++
                metrics.record(CallOutcome(message.method, ok = false, reason = "unsupported"))
                answer(FrameProtocol.failure(message.id, "unsupported", message.method))
            }
            is FrameMessage.Call -> call(message.id, message.method, message.args)
            is FrameMessage.Legacy -> legacy(message)
            is FrameMessage.Subscribe -> subscribe(message)
            is FrameMessage.Unsubscribe -> subscriptions.remove(message.subscription)?.invoke()
            // Host API 1.6: an error the frame caught is counted.
            is FrameMessage.FrameError -> metrics.frameErrors++
            is FrameMessage.Anchor -> anchor(message)
            is FrameMessage.AnchorRemove -> {
                anchorsOpened.remove(message.id)
                clearDiscussion(message.id)
            }
            is FrameMessage.Height -> {
                val height = message.height.coerceIn(0.0, 20_000.0)
                metrics.height = height
                if (height > 0 && metrics.initAt != null && metrics.firstRenderAt == null) {
                    metrics.firstRenderAt = clock()
                    listener.onFirstRender()
                }
                listener.onHeight(height)
                message.empty?.let(::contentEmpty)
            }
        }
    }

    private var emptyJob: Job? = null
    private var saidEmpty = false

    /**
     * What the view drew changed. Empty counts only once it held for [EMPTY_SETTLE_MS] with no
     * call in flight (a panel loading its rows draws nothing yet); drawing anything ends it at once.
     */
    private fun contentEmpty(empty: Boolean) {
        metrics.empty = empty
        emptyJob?.cancel()
        emptyJob = null
        if (!empty) {
            if (saidEmpty) {
                saidEmpty = false
                listener.onEmpty(false)
            }
            return
        }
        if (saidEmpty || metrics.initAt == null) return
        emptyJob = scope.launch {
            do {
                delay(EMPTY_SETTLE_MS)
            } while (metrics.pending.isNotEmpty())
            if (!closed && metrics.empty && !saidEmpty) {
                saidEmpty = true
                listener.onEmpty(true)
            }
        }
    }

    fun setPath(path: String) = send(FrameProtocol.path(path))

    fun setLocale(locale: String) = send(FrameProtocol.locale(locale))

    /**
     * The app's theme or the system text size changed: the frame follows at once (`appearance`),
     * and a frame not started yet gets it with its `init`.
     */
    fun setAppearance(theme: String?, fontScale: Double) {
        if (theme == this.theme && fontScale == this.fontScale) return
        this.theme = theme
        this.fontScale = fontScale
        if (initSent) send(FrameProtocol.appearance(theme, fontScale))
    }

    /** The person tapped in the frame (the platform's web view saw it; the page cannot fake it). */
    fun noteUserGesture() = dispatcher.noteUserGesture()

    /**
     * Whether a link the frame followed may open anything: within the calls budget, and right
     * after a tap of the person (one tap, one link).
     */
    fun admitLinkFollow(): Boolean {
        if (closed) return false
        val admitted = gate.admitLinkFollow() && dispatcher.consumeUserGesture()
        metrics.dropped = gate.dropped
        return admitted
    }

    /**
     * Ends the frame: subscriptions stopped, nothing more sent to the page. A call already in
     * flight is carried out and recorded (a frame covered by a screen it opened, or left while a
     * decision or a write was on its way, never leaves that write half-known); its answer goes
     * nowhere. One still running after [CLOSE_GRACE_MS] is dropped, and recorded as such
     * ([CLOSED_DROPPED]).
     */
    fun close() {
        if (closed) return
        closed = true
        // Nothing more is taken from the page: a leaving call waiting for its flush goes on now.
        flushes.values.forEach { it.complete(Unit) }
        flushes.clear()
        subscriptions.values.forEach { it() }
        subscriptions.clear()
        initJob?.cancel()
        emptyJob?.cancel()
        val inFlight = callJobs.filter { it.isActive }
        callJobs.clear()
        if (inFlight.isEmpty()) {
            scope.cancel()
            return
        }
        scope.launch {
            withTimeoutOrNull(CLOSE_GRACE_MS) { inFlight.joinAll() }
            scope.cancel()
        }
    }

    private fun track(job: Job) {
        callJobs.removeAll { !it.isActive }
        callJobs += job
    }

    private fun onReady() {
        if (metrics.readyAt == null) metrics.readyAt = clock()
        listener.onReady()
        if (initJob?.isActive == true) return
        // A frame that keeps saying ready gets its bundle once, and once again at most.
        if (initSends >= MAX_INIT_SENDS) {
            gate.noteDropped(DropReason.RATE_LIMITED)
            metrics.dropped = gate.dropped
            return
        }
        initSends++
        initJob = scope.launch {
            val source = try {
                bundleSource()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                metrics.loadFailure = e.message ?: "The app could not be loaded"
                listener.onLoadFailed(e.message ?: "The app could not be loaded")
                return@launch
            }
            send(
                buildJsonObject {
                    put("kind", "init")
                    put("app", frame.app)
                    put("exportName", init.exportName)
                    put("source", source)
                    put("props", JsonObject(FrameProtocol.frameProps(init.props)))
                    put("locale", init.locale)
                    put("theme", theme?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull)
                    // The host page puts its own stylesheet here (native-host-page.ts).
                    put("css", "")
                    put("hostOrigin", init.hostOrigin)
                    put("path", init.path)
                    put("context", init.context ?: JsonNull)
                    put("slots", init.slots)
                },
            )
            // The text size is not an init field: it follows at once, before the app draws.
            send(FrameProtocol.appearance(theme, fontScale))
            initSent = true
            metrics.initAt = clock()
        }
    }

    private fun call(id: Long, method: HostMethod, args: List<JsonElement>) {
        metrics.callsReceived++
        metrics.began(method.wire)
        track(
            scope.launch {
                try {
                    answerCall(id, method, args)
                } finally {
                    metrics.ended(method.wire)
                }
            },
        )
    }

    private suspend fun answerCall(id: Long, method: HostMethod, args: List<JsonElement>) {
        val answer = try {
            dispatcher.answer(method, args)
        } catch (e: CancellationException) {
            // Never a silent end: the record names it (a closed frame's call still running after
            // the grace, or anything else that cancelled it), and an open frame hears a refusal
            // instead of a promise that never settles.
            val reason = if (closed) CLOSED_DROPPED else CANCELLED
            metrics.record(CallOutcome(method.wire, ok = false, reason = reason))
            answer(FrameProtocol.failure(id, reason))
            throw e
        } catch (e: FrameUnsupportedException) {
            metrics.record(CallOutcome(method.wire, ok = false, reason = "unsupported"))
            answer(FrameProtocol.failure(id, "unsupported", e.method))
            return
        } catch (e: FrameCallException) {
            metrics.record(CallOutcome(method.wire, ok = false, reason = e.message ?: "refused"))
            answer(FrameProtocol.failure(id, e.message ?: "refused", code = e.code))
            return
        } catch (e: Exception) {
            metrics.record(CallOutcome(method.wire, ok = false, reason = e.message ?: "failed"))
            answer(FrameProtocol.failure(id, e.message ?: "failed"))
            return
        }
        metrics.record(CallOutcome(method.wire, ok = true))
        when (answer) {
            is HostAnswer.Value -> answer(FrameProtocol.result(id, answer.value))
            is HostAnswer.Bytes -> answerBytes(id, answer)
        }
    }

    private fun legacy(message: FrameMessage.Legacy) {
        if (message.closeTab) {
            // Closing the view ends the frame like a screen pushed over it: the posts before first.
            track(
                scope.launch {
                    if (flushPage()) listener.onCloseRequested()
                },
            )
            return
        }
        val method = message.method ?: return
        track(
            scope.launch {
                try {
                    dispatcher.answer(method, message.args)
                    metrics.record(CallOutcome(method.wire, ok = true, legacy = true))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // The legacy bridge has no answer channel: a refusal is simply not done.
                    metrics.record(CallOutcome(method.wire, ok = false, reason = e.message ?: "refused", legacy = true))
                }
            },
        )
    }

    private fun subscribe(message: FrameMessage.Subscribe) {
        val source = entityChanges ?: return
        if (subscriptions.containsKey(message.subscription)) return
        if (subscriptions.size >= MAX_SUBSCRIPTIONS) {
            gate.noteDropped(DropReason.RATE_LIMITED)
            metrics.dropped = gate.dropped
            return
        }
        val keys = FrameCallState.appEntityKeys(frame.app, message.keys)
        if (keys.isEmpty()) return
        val subscription = message.subscription
        subscriptions[subscription] = source.subscribe(keys, message.debounceMs) { events ->
            send(FrameProtocol.entityChange(subscription, events))
        }
    }

    private fun answer(message: JsonObject) {
        metrics.callsAnswered++
        send(message)
    }

    @OptIn(ExperimentalEncodingApi::class)
    private fun answerBytes(id: Long, bytes: HostAnswer.Bytes) {
        metrics.callsAnswered++
        if (closed) return
        post(
            buildJsonObject {
                put("t", "blob")
                put("id", id)
                put("type", bytes.contentType.take(200))
                put("b64", Base64.encode(bytes.bytes))
            }.toString(),
        )
    }

    private fun send(message: JsonObject) {
        if (closed) return
        post(buildJsonObject { put("t", "frame"); put("m", message) }.toString())
    }

    companion object {
        /** The first `init` and one resend. */
        const val MAX_INIT_SENDS: Int = 2

        /** Live entity-change subscriptions of one frame. */
        const val MAX_SUBSCRIPTIONS: Int = 32

        /** How long a closed frame's calls in flight may still take before they are dropped. */
        const val CLOSE_GRACE_MS: Long = 15_000

        /** The outcome of a closed frame's call dropped after [CLOSE_GRACE_MS]. */
        const val CLOSED_DROPPED: String = "dropped: still running when the closed frame's grace ended"

        /** The outcome of a call cancelled while its frame was open. */
        const val CANCELLED: String = "cancelled"

        /** The most slot anchors one frame opens (the web page's `MAX_ANCHORS`). */
        const val MAX_ANCHORS: Int = 20

        /** How long a view must stay empty, its calls answered, before the chrome says so. */
        const val EMPTY_SETTLE_MS: Long = 1_200

        /** The longest a leaving call waits for the page's `flushed` (a page that never answers). */
        const val FLUSH_WAIT_MS: Long = 1_000
    }
}
