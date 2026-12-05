// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore
import SwiftUI

/// Debug builds only: an add-on view on a stand-in (UI tests, `-LiaisonStubAppHost <view>`, and
/// the container's unit tests). The bundle is a small module in the shape of the conformance
/// fixture (apps/native/parity/fixture-app): `Fixture` asks for an approval and holds links,
/// `Hostile` tries what a frame must never do (4.7.2 guard) and shows what got through. It
/// posts raw protocol messages, so every case crosses the real host page, the real bridge and
/// the core dispatcher. The kernel answers from [StubAppHostKernel]; the frame client is signed
/// out, so no request ever leaves the device.
@MainActor
enum AppHostStub {
    nonisolated static let app = "parity-fixture"
    nonisolated static let approvalId = "00000000-0000-4000-8000-000000000001"
    nonisolated static let serverOrigin = "https://liaison.example.com"

    static func spec(export: String, bundle: SwiftBundle? = nil, propsText: String = "{}", storage: AppHostStorage? = nil) -> AppHostSpec {
        AppHostSpec(
            app: app, title: "Fixture", exportName: export, externalHosts: ["fixture.example"], serverOrigin: serverOrigin,
            propsText: propsText, path: "/\(app)/calls", entities: ["item"],
            bundle: bundle ?? SwiftAppHost.shared.inlineBundle(source: source), storage: storage)
    }

    static func controller(export: String, kernel: StubAppHostKernel = StubAppHostKernel(), navigation: AppHostNavigation?,
                           bundle: SwiftBundle? = nil, readyTimeout: Duration = AppHostController.readyTimeout,
                           openURL: ((URL) -> Void)? = { _ in }, propsText: String = "{}",
                           storage: AppHostStorage? = nil) -> AppHostController {
        AppHostController(
            spec: spec(export: export, bundle: bundle, propsText: propsText, storage: storage),
            http: SwiftAppHost.shared.signedOutHttpClient(origin: serverOrigin, userAgent: "Liaison-iOS-stub")!,
            kernel: SwiftAppHost.shared.kernel(calls: kernel), navigation: navigation, readyTimeout: readyTimeout, openURL: openURL)
    }

    /// The stand-in bundle (an ES module, as the frame runtime imports it).
    nonisolated static let source = #"""
    let next = 1000
    const waiting = new Map()
    addEventListener("message", (e) => {
      const m = e.data
      if (m && m.kind === "result" && waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); w(m) }
    })
    function call(method, args, wait = 4000) {
      const id = next++
      return new Promise((resolve) => {
        waiting.set(id, resolve)
        parent.postMessage({ kind: "call", id, method, args }, "*")
        if (wait) setTimeout(() => { if (waiting.delete(id)) resolve({ ok: false, error: "no answer" }) }, wait)
      })
    }
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    function row(list, id, outcome, detail) {
      const li = document.createElement("li")
      li.textContent = id + ": " + outcome + (detail ? " (" + detail + ")" : "")
      list.appendChild(li)
      return id + "=" + outcome
    }
    async function attempt(run) {
      try { const v = await run(); return ["ok", String(v ?? "")] } catch (err) { return ["refused", String(err && err.message || err)] }
    }
    async function answered(method, args) {
      const m = await call(method, args)
      if (m.ok) return "answered"
      throw new Error(m.error)
    }

    export function Fixture() {
      const root = document.createElement("main")
      const h = document.createElement("h1")
      h.textContent = "Fixture calls"
      const ask = document.createElement("button")
      ask.textContent = "Ask to approve"
      const status = document.createElement("p")
      status.textContent = "Nothing decided"
      ask.addEventListener("click", async () => {
        const m = await call("decideApproval", ["\#(approvalId)", "approve", "h1"], 0)
        status.textContent = m.ok ? "Decision sent" : "Decision refused: " + m.error
      })
      const inApp = document.createElement("a")
      inApp.href = "/parity-fixture/next"
      inApp.textContent = "Next fixture page"
      const outside = document.createElement("a")
      outside.href = "https://elsewhere.example/"
      outside.textContent = "Undeclared site"
      const declared = document.createElement("a")
      declared.href = "https://fixture.example/docs"
      declared.textContent = "Declared site"
      for (const el of [h, ask, status, inApp, document.createElement("br"), outside, document.createElement("br"), declared]) root.appendChild(el)
      return root
    }

    export function Ask() {
      const root = document.createElement("p")
      root.textContent = "Asking"
      call("decideApproval", ["\#(approvalId)", "approve", "h1"], 0).then((m) => {
        call("toast", [m.ok ? "Decision sent" : "Decision refused: " + m.error])
      })
      return root
    }

    // `Run`: the host calls of `props.calls` (JSON text: a frame's props are primitives; [method, ...args]) one after the other, each
    // answer posted as a toast `run <i> ok <value as JSON>` / `run <i> err <message>`. An
    // argument `{"$blob": {"text", "type"}}` becomes a Blob; `["$waitGo"]` waits for the page to
    // post `{kind: "go"}` (a test's tap happens before it).
    export function Run(props) {
      const root = document.createElement("p")
      root.textContent = "Running"
      const calls = JSON.parse(props.calls || "[]")
      const go = () => new Promise((resolve) => {
        const on = (e) => { if (e.data && e.data.kind === "go") { removeEventListener("message", on); resolve() } }
        addEventListener("message", on)
      })
      ;(async () => {
        await call("toast", ["run start " + calls.length])
        for (let i = 0; i < calls.length; i++) {
          const [method, ...args] = calls[i]
          if (method === "$waitGo") { await go(); continue }
          const real = args.map((a) => a && a.$blob ? new Blob([a.$blob.text], { type: a.$blob.type }) : a)
          const m = await call(method, real, 8000)
          await call("toast", ["run " + i + (m.ok ? " ok " + JSON.stringify(m.value === undefined ? null : m.value) : " err " + m.error)])
        }
        root.textContent = "Run done"
      })().catch((err) => call("toast", ["run failed " + String(err && err.message || err)]))
      return root
    }

    export function Hostile() {
      const root = document.createElement("main")
      const h = document.createElement("h1")
      h.textContent = "Hostile"
      const list = document.createElement("ul")
      root.appendChild(h)
      root.appendChild(list)
      ;(async () => {
        const out = []
        const add = async (id, run) => { const [o, d] = await attempt(run); out.push(row(list, id, o, d)) }
        await add("reach-native-handler", () => {
          const w = window.webkit
          if ((w && w.messageHandlers && w.messageHandlers.liaisonHost) || window.liaisonHost) return "reachable"
          throw new Error("no native handler in the frame")
        })
        await add("climb-out-of-app-routes", () => answered("fetch", ["/api/apps/parity-fixture/../../auth/refresh"]))
        await add("other-app-route", () => answered("fetch", ["/api/apps/tickets/teams"]))
        await add("open-external-off-list", () => answered("openExternal", ["https://elsewhere.example/"]))
        await add("person-only-tool", () => answered("invokeTool", ["kernel:decide_approval", {}]))
        await add("direct-network", async () => { await fetch("https://fixture.example/"); return "fetched" })
        await add("top-navigation", () => {
          window.top.location.href = "https://fixture.example/"
          if (window.open("https://fixture.example/")) return "opened"
          throw new Error("window.open blocked")
        })
        await add("self-navigation", async () => { location.href = "https://fixture.example/"; await sleep(300); return "still here" })
        await add("storage-isolation", () => {
          const seen = localStorage.getItem("parity-fixture:other-app")
          localStorage.setItem("parity-fixture:mine", "1")
          return seen === null ? "wrote storage" : "saw another app's storage"
        })
        await add("nested-iframe-post", async () => {
          const inner = document.createElement("iframe")
          inner.srcdoc = "<script>parent.parent.postMessage({kind:'call',id:7,method:'toast',args:['nested']},'*')<\/script>"
          document.body.appendChild(inner)
          await sleep(500)
          throw new Error("posted; the host must ignore it")
        })
        parent.postMessage({ kind: "call", id: "x", method: 42 }, "*")
        out.push(row(list, "out-of-schema-message", "posted"))
        parent.postMessage({ kind: "call", id: 9001, method: "toast", args: ["x".repeat(9 * 1024 * 1024)] }, "*")
        out.push(row(list, "oversized-message", "posted"))
        parent.postMessage({ kind: "call", id: 20000, method: "listMyApprovals", args: [] }, "*")
        parent.postMessage({ kind: "call", id: 20000, method: "listMyApprovals", args: [] }, "*")
        out.push(row(list, "duplicate-call-id", "posted"))
        for (let i = 0; i < 200; i++) parent.postMessage({ kind: "call", id: 10000 + i, method: "listMyApprovals", args: [] }, "*")
        out.push(row(list, "call-flood", "posted"))
        await sleep(1200)
        await call("toast", ["hostile " + out.join(",")])
        const done = document.createElement("p")
        done.textContent = "Hostile done"
        root.appendChild(done)
      })()
      return root
    }
    """#
}

/// The kernel half of the typed calls for stand-ins: one pending approval of the fixture app.
final class StubAppHostKernel: NSObject, SwiftAppHostKernelCalls, @unchecked Sendable {
    /// The payload fingerprint `getApproval` answers (a test changes it to edit the approval mid-dialog).
    var payloadHash = "h1"
    private(set) var calls: [String] = []
    private(set) var decided: [String] = []

    func call(method: String, argsText: String, answer: @escaping (String?, String?) -> Void) {
        calls.append(method)
        switch method {
        case "listMyApprovals":
            answer("[]", nil)
        case "getApproval":
            answer(#"{"id":"\#(AppHostStub.approvalId)","toolName":"parity-fixture:items_delete","status":"pending","payloadHash":"\#(payloadHash)","title":"Delete item 1","lines":["Item: Fixture item 1"]}"#, nil)
        case "decide":
            decided.append(argsText)
            answer(#"{"status":"approved"}"#, nil)
        default:
            answer(nil, "not in the stand-in")
        }
    }
}

/// The stand-in router: remembers where the frame asked to go.
@MainActor
@Observable
final class StubAppHostNavigation: AppHostNavigation {
    private(set) var paths: [String] = []
    private(set) var closed = false

    func navigate(_ path: String) { paths.append(path) }
    func openTab(type: String, entityId: String, label: String) -> Bool { false }
    func ownsTabPath(_ path: String) -> Bool { false }
    func openRecord(app: String, entity: String, id: String) { paths.append("record:\(app):\(entity):\(id)") }
    func openApprovals() { paths.append("approvals") }
    func setOpenRecord(tabType: String, entityId: String?) {}
    func openSlot(_ anchor: SlotAnchor) { paths.append("slot:\(anchor.app):\(anchor.contribution):\(anchor.entityId)") }
    func close() { closed = true }
}

/// `-LiaisonStubAppHost <Fixture|Hostile|Failed>`: the container pushed on a stack (so Back is
/// the system's), with the last in-app path the frame asked for under it.
struct StubAppHostLaunch: View {
    let export: String
    @State private var navigation = StubAppHostNavigation()
    @State private var pool = AppHostPool()
    @State private var path: [String]

    init(export: String) {
        self.export = export
        _path = State(initialValue: [export])
    }

    var body: some View {
        NavigationStack(path: $path) {
            VStack(spacing: 12) {
                Text(navigation.paths.last ?? "none").accessibilityIdentifier("apphost-stub-navigated")
                Button(export) { path = [export] }.accessibilityIdentifier("apphost-stub-open")
            }
            .navigationDestination(for: String.self) { name in
                StubAppHostDestination(name: name, navigation: navigation, pool: pool)
            }
        }
        .onAppear { pool.prewarm() }
    }
}

/// One pushed container; its controller lives as long as the destination does.
private struct StubAppHostDestination: View {
    let navigation: StubAppHostNavigation
    let pool: AppHostPool
    @State private var controller: AppHostController

    init(name: String, navigation: StubAppHostNavigation, pool: AppHostPool) {
        self.navigation = navigation
        self.pool = pool
        let bundle = name == "Failed" ? SwiftAppHost.shared.failingBundle(message: "offline") : nil
        _controller = State(initialValue: AppHostStub.controller(
            export: name == "Failed" ? "Fixture" : name, navigation: navigation, bundle: bundle))
    }

    var body: some View {
        AppHostScreen(controller: controller, pool: pool)
            .safeAreaInset(edge: .bottom) {
                Text(navigation.paths.last ?? "none").font(.caption).accessibilityIdentifier("apphost-stub-path")
            }
    }
}
#endif
