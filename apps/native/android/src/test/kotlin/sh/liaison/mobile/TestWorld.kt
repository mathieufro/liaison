// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import java.io.IOException
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.realtime.Connectivity
import sh.liaison.core.realtime.WsConnection
import sh.liaison.core.realtime.WsIncoming
import sh.liaison.core.realtime.WsTransport
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.ServerRegistry
import sh.liaison.mobile.app.AppEnvironment
import sh.liaison.mobile.app.AppPush
import sh.liaison.mobile.app.PushNotices
import sh.liaison.mobile.signin.SignupMemory
import sh.liaison.mobile.app.AppLockSettings
import sh.liaison.mobile.app.AppModel
import sh.liaison.mobile.signin.CloudSignIn
import sh.liaison.mobile.signin.CloudSignup
import sh.liaison.mobile.signin.UnavailableCloudSignIn
import sh.liaison.mobile.signin.UnavailableCloudSignup

val SERVER: ServerOrigin = ServerOrigin.parse("https://liaison.example.com")!!

const val PROFILE_JSON =
    """{"data":{"id":"u1","orgId":"o1","email":"ada@example.com","name":"Ada Lovelace","status":"active","totpEnabled":false,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}}"""

const val POLICY_JSON = """{"data":{"android":"2.0.0","desktop":"1.0.0","ios":"2.0.0","servedShell":false,"settingsSchema":1}}"""

const val ATTENTION_JSON =
    """{"data":{"errors":[],"items":[
      {"action":{"type":"open_entity","entityId":"t1","tabType":"thread"},"app":"kernel","entity":"thread","entityId":"t1","id":"a1","kind":"mention","occurredAt":"2026-11-28T09:41:00Z","summary":"Claire mentioned you in Returns","urgency":0.4},
      {"action":{"type":"open_entity","entityId":"ap1","tabType":"approval"},"app":"kernel","entity":"approval_request","entityId":"ap1","id":"a2","kind":"approval","occurredAt":"2026-11-28T08:00:00Z","summary":"Approve the refund for order 1042","urgency":0.9}
    ]}}"""

fun threadJson(id: String, title: String, unread: Int = 0) =
    """{"createdAt":"2026-11-01T00:00:00Z","discoverable":false,"handle":"h-$id","id":"$id","isMuted":false,"isPinned":false,"isPinnedByUser":false,
       "notifyAllPosts":false,"participants":[],"tainted":false,"type":"thread","unreadCount":$unread,"updatedAt":"2026-11-27T10:00:00Z","title":"$title"}"""

val THREADS_JSON = """{"data":[${threadJson("t1", "Returns", 2)},${threadJson("t2", "Weekly sales review")}],"meta":{"hasMore":false}}"""

fun tokensJson(access: String = "A0", refresh: String = "R0") = """{"data":{"accessToken":"$access","refreshToken":"$refresh"}}"""

/** A MockEngine Liaison: each path answers from [routes] (a request it does not know is a 404). */
class FakeLiaison {
    val routes = mutableMapOf<String, MockRequestHandleScope.(HttpRequestData) -> HttpResponseData>()
    private val _seen = MutableStateFlow<List<String>>(emptyList())
    val seen: List<String> get() = _seen.value
    @Volatile var unreachable = false

    init {
        ok("/api/client-policy", POLICY_JSON)
        ok("/api/users/me", PROFILE_JSON)
        ok("/api/attention-items", ATTENTION_JSON)
        ok("/api/threads", THREADS_JSON)
        ok("/api/auth/login", tokensJson())
        ok("/api/auth/refresh", tokensJson("A1", "R1"))
        ok("/api/auth/ws-ticket", """{"data":{"ticket":"wt1"}}""")
        ok("/api/auth/logout", """{"data":{"ok":true}}""")
    }

    fun ok(path: String, body: String) {
        routes[path] = { json(body) }
    }

    fun fail(path: String, status: HttpStatusCode, code: String, extra: String = "") {
        routes[path] = { json("""{"error":{"code":"$code","message":"nope"$extra}}""", status) }
    }

    private val dropAnswer = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** The request to [path] reaches the server (it is seen) but its answer is lost. */
    fun unreachableFor(path: String) {
        dropAnswer += path
    }

    val engine = MockEngine { request ->
        val path = request.url.encodedPath
        _seen.update { it + path }
        if (unreachable || path in dropAnswer) throw IOException("no route to host")
        val handler = routes[path] ?: return@MockEngine json("""{"error":{"message":"not found"}}""", HttpStatusCode.NotFound)
        handler(request)
    }

    fun bodyOf(request: HttpRequestData): String = (request.body as? TextContent)?.text ?: ""
}

fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK): HttpResponseData =
    respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

class FakeConnectivity(initial: Boolean = true) : Connectivity {
    private val state = MutableStateFlow(initial)
    override val online: StateFlow<Boolean> = state.asStateFlow()

    fun set(value: Boolean) {
        state.value = value
    }
}

class FakeAppLock(initial: Boolean = false) : AppLockSettings {
    private val state = MutableStateFlow(initial)
    override val enabled: StateFlow<Boolean> = state.asStateFlow()

    override fun setEnabled(value: Boolean) {
        state.value = value
    }
}

/** A socket that records its connects and stays open, silent, until closed. */
class FakeTransport : WsTransport {
    @Volatile var connects = 0
    @Volatile var closes = 0

    /** Every frame the app sent, in order. */
    val sent: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())

    override suspend fun connect(url: String): WsConnection {
        connects++
        val incoming = Channel<WsIncoming>(Channel.UNLIMITED)
        return object : WsConnection {
            override val incoming = incoming

            override suspend fun send(text: String) {
                sent += text
            }

            override suspend fun close(code: Int) {
                closes++
                incoming.close()
            }
        }
    }
}

/** One app under test: a fake server, in-memory stores, a confined scope for the model. */
class TestWorld(
    val server: FakeLiaison = FakeLiaison(),
    val connectivity: FakeConnectivity = FakeConnectivity(),
    val appLock: FakeAppLock = FakeAppLock(),
    val cloud: CloudSignIn = UnavailableCloudSignIn,
    val signup: CloudSignup = UnavailableCloudSignup,
    val store: InMemorySecureStore = InMemorySecureStore(),
    realtimeGraceMs: Long = 50,
    val push: AppPush = AppPush(),
    val signupMemory: SignupMemory = SignupMemory.InMemory(),
    /** The model's monotonic clock (ms); tests move it to age a lock prompt. */
    val clock: java.util.concurrent.atomic.AtomicLong = java.util.concurrent.atomic.AtomicLong(1_000_000),
) {
    /** The servers whose notifications the app cleared (sign-out, session end). */
    val clearedNotices: MutableList<ServerOrigin> = java.util.Collections.synchronizedList(mutableListOf())

    /** Where opened attachments are written (deleted with the world). */
    val attachmentRoot: java.io.File = java.nio.file.Files.createTempDirectory("attachments").toFile()
    val attachments = sh.liaison.mobile.threads.AttachmentStore(attachmentRoot)

    /** The settle keys of each server's notifications in the shade (the badge sync withdraws them). */
    val shade: MutableMap<ServerOrigin, MutableList<String>> = java.util.concurrent.ConcurrentHashMap()

    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    val scope = CoroutineScope(SupervisorJob() + thread)
    val transport = FakeTransport()
    val registry = ServerRegistry(store)
    val client = ClientInfo(ClientPlatform.ANDROID, "2.0.0")

    val env = AppEnvironment(
        registry = registry,
        connectionFor = { origin -> ServerConnection(origin, client, store, NoopLogger, server.engine) },
        connectivity = connectivity,
        cloudSignIn = cloud,
        cloudSignup = signup,
        appLock = appLock,
        secureStore = store,
        cache = null,
        cacheDispatcher = Dispatchers.Unconfined,
        realtimeTransport = { transport },
        push = push,
        notices = object : PushNotices {
            override fun clear(server: ServerOrigin) {
                clearedNotices += server
            }

            override fun settleKeys(server: ServerOrigin): List<String> = shade[server].orEmpty().toList()

            override fun withdraw(server: ServerOrigin, settled: Set<String>) {
                shade[server]?.removeAll(settled)
            }
        },
        signupMemory = signupMemory,
        attachments = attachments,
    )

    val app: AppModel by lazy { AppModel(env, scope, realtimeGraceMs, nowMs = { clock.get() }) }

    /** Runs [block] on the model's own thread (the app calls it on Main). */
    fun <T> onModel(block: () -> T): T = kotlinx.coroutines.runBlocking(thread) { block() }

    fun close() {
        scope.cancel()
        thread.close()
        attachmentRoot.deleteRecursively()
    }
}

/** Polls [condition] for up to [timeoutMs] (the model works on its own thread). */
fun eventually(timeoutMs: Long = 5_000, message: String = "condition", condition: () -> Boolean) {
    val end = System.currentTimeMillis() + timeoutMs
    while (System.currentTimeMillis() < end) {
        if (condition()) return
        Thread.sleep(10)
    }
    throw AssertionError("timed out waiting for $message")
}

/** Self-hosted, password: what a first launch does to reach the tabs. */
fun TestWorld.signInWithPassword() {
    val flow = app.signIn.value!!
    onModel { flow.useSelfHosted() }
    onModel { flow.submitAddress("liaison.example.com") }
    eventually(message = "server email step") { flow.state.value.step is sh.liaison.mobile.signin.SignInStep.ServerEmail }
    onModel { flow.usePassword("ada@example.com") }
    onModel { flow.submitPassword("ada@example.com", "correct horse") }
    eventually(message = "signed in") { app.state.value.phase == sh.liaison.mobile.app.AppPhase.Signed(SERVER) }
    eventually(message = "profile") { app.workspace.value?.profile?.value?.name == "Ada Lovelace" }
}
