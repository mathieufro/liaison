// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

/// The add-on container's own files (the host page and the frame document), served from the
/// app's bundle at `liaison-app://apphost/` (App Store 4.7.2 guard, rules 4 and 5).
///
/// Built at build time from apps/web/src/app-frame (scripts/build-apphost-assets.sh), never
/// committed. The host page's relay (`app-host.js`) runs as a user script in the container's
/// own content world ([AppHostWebView.world]); the page's own `<script src>` copy is refused,
/// so the relay never runs where the page's scripts run.
enum AppHostAssets {
    static let scheme = "liaison-app"
    static let host = "apphost"
    static let origin = "liaison-app://apphost"
    static let hostPage = "app-host.html"
    static let hostScript = "app-host.js"
    static let frameDocument = "app-frame.html"
    static let hostPageURL = URL(string: "\(origin)/\(hostPage)")!
    static let frameDocumentURL = URL(string: "\(origin)/\(frameDocument)")!

    /// The bundle folder holding the three files.
    static var directory: URL? { Bundle.main.url(forResource: "apphost", withExtension: nil) }

    /// The relay script, injected into the content world (nil when the build has no assets).
    static func relaySource() -> String? {
        directory.flatMap { try? String(contentsOf: $0.appendingPathComponent(hostScript), encoding: .utf8) }
    }

    /// The file a request may get, or nil (refused): the host page as the main document only, the
    /// frame document only as a frame of the host page. Exact URLs: no query, no other path.
    static func asset(for url: URL?, mainDocument: URL?) -> String? {
        guard let url else { return nil }
        if url == hostPageURL { return mainDocument == hostPageURL ? hostPage : nil }
        if url == frameDocumentURL { return mainDocument == hostPageURL ? frameDocument : nil }
        return nil
    }

    static func mime(of asset: String) -> String { asset.hasSuffix(".js") ? "text/javascript" : "text/html" }
}

/// Which navigations the container lets through: the host page once as the main frame, the
/// frame document once as its frame; everything else is denied (rule 5).
enum AppHostNavigationPolicy: Equatable {
    case allowHostPage
    case allowFrameDocument
    case deny

    static func decide(url: URL?, isMainFrame: Bool, hasTarget: Bool, hostPageLoaded: Bool, frameLoaded: Bool) -> AppHostNavigationPolicy {
        guard hasTarget, let url else { return .deny }
        if isMainFrame { return url == AppHostAssets.hostPageURL && !hostPageLoaded ? .allowHostPage : .deny }
        return url == AppHostAssets.frameDocumentURL && hostPageLoaded && !frameLoaded ? .allowFrameDocument : .deny
    }
}

/// What the container hears from its web view (always on the main thread).
protocol AppHostWebEvents: AnyObject {
    /// A post of the host page's main frame, from the container's content world.
    func hostMessage(_ text: String)
    /// A link the frame followed (denied): the core decides whether it goes anywhere.
    func linkFollowed(_ url: URL)
    /// A navigation or request the container refused (counted for the parity gate).
    func refused(_ url: URL?)
    /// The web content process ended: the view is gone.
    func contentProcessGone()
    /// The person lifted a finger on the web view (a real touch; never the page's own events).
    func userGesture()
}

/// Sees the person's touches on the web view without taking them: the page still gets every
/// touch, and the container learns that a real tap happened (what opening a page outside
/// Liaison needs, ACS-4). Never recognises, so it never cancels or delays anything.
final class AppHostTouchObserver: UIGestureRecognizer, UIGestureRecognizerDelegate {
    var onTouchEnded: (() -> Void)?

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        delegate = self
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        onTouchEnded?()
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        state = .failed
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

/// One add-on web view (rule 6: a view serves one frame and is destroyed after, never reused).
///
/// - Strictest settings: a non-persistent data store of its own, no page JavaScript by default
///   (only the two assets get it), no popups, no media autoplay, AirPlay or picture in picture,
///   no link previews, no data detectors, not inspectable.
/// - It loads nothing but its own files through [AppHostSchemeHandler]: no file URL, no network.
/// - The one channel to native is the `liaisonHost` script message handler in [world], reached
///   only from the host page's main frame (rule 1); see [AppHostBridge.accepts].
@MainActor
final class AppHostWebView {
    nonisolated static let worldName = "liaison-apphost"
    nonisolated static let handlerName = "liaisonHost"
    static var world: WKContentWorld { WKContentWorld.world(name: worldName) }
    /// The relay's receiving global (native-host-page.ts `IOS_DELIVER_GLOBAL`).
    nonisolated static let deliverGlobal = "__liaisonHostDeliver"

    let webView: WKWebView
    private let bridge: AppHostBridge
    private(set) var started = false
    private(set) var destroyed = false

    /// The sandboxed frame once it loads (tests).
    var frameInfo: WKFrameInfo? { bridge.frameInfo }

    init(relaySource: String? = AppHostAssets.relaySource()) {
        let bridge = AppHostBridge()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(bridge, forURLScheme: AppHostAssets.scheme)
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.preferences.isElementFullscreenEnabled = false
        config.preferences.isFraudulentWebsiteWarningEnabled = true
        config.allowsInlineMediaPlayback = false
        config.allowsAirPlayForMediaPlayback = false
        config.allowsPictureInPictureMediaPlayback = false
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.dataDetectorTypes = []
        config.upgradeKnownHostsToHTTPS = true
        let content = config.userContentController
        if let relaySource {
            content.addUserScript(WKUserScript(source: relaySource, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: Self.world))
        }
        content.add(WeakMessageHandler(bridge), contentWorld: Self.world, name: Self.handlerName)
        let view = WKWebView(frame: .zero, configuration: config)
        view.isInspectable = false
        view.allowsLinkPreview = false
        view.allowsBackForwardNavigationGestures = false
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.navigationDelegate = bridge
        view.uiDelegate = bridge
        bridge.webView = view
        webView = view
        self.bridge = bridge
    }

    /// Bridges the view to [events] and loads the host page. Answers the sender to the page.
    /// Once per view: a view serves one frame.
    func start(events: AppHostWebEvents) -> (String) -> Void {
        precondition(!started && !destroyed, "an add-on web view serves one frame")
        started = true
        bridge.events = events
        let touches = AppHostTouchObserver()
        touches.onTouchEnded = { [weak events] in events?.userGesture() }
        webView.addGestureRecognizer(touches)
        webView.load(URLRequest(url: AppHostAssets.hostPageURL))
        return { [weak self] text in self?.send(text) }
    }

    /// Sends [text] to the relay in the container's content world (as an argument, never as code).
    private func send(_ text: String) {
        guard !destroyed else { return }
        webView.callAsyncJavaScript(
            "const deliver = window[name]; if (typeof deliver === 'function') deliver(text)",
            arguments: ["name": Self.deliverGlobal, "text": text], in: nil, in: Self.world, completionHandler: nil)
    }

    /// Ends the view: no handler, no script, no delegate, out of the hierarchy. Never reused.
    func destroy() {
        guard !destroyed else { return }
        destroyed = true
        bridge.events = nil
        webView.stopLoading()
        let content = webView.configuration.userContentController
        content.removeAllScriptMessageHandlers()
        content.removeAllUserScripts()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
    }
}

/// The user content controller keeps its handler alive; this keeps the bridge weak.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

/// The web view's delegates: the asset server, the bridge's receiving end, the navigation
/// policy and the page's would-be dialogs, windows and permissions (all refused).
@MainActor
final class AppHostBridge: NSObject, WKURLSchemeHandler, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    weak var webView: WKWebView?
    weak var events: AppHostWebEvents?
    private(set) var hostPageLoaded = false
    private(set) var frameLoaded = false
    /// The sandboxed frame, once it started loading (tests read its document through it).
    private(set) var frameInfo: WKFrameInfo?

    /// Whether a post may reach native (rule 1): the host page's main frame, at the container's
    /// own origin, from the container's content world. The sandboxed frame (an opaque origin, the
    /// page world) and any nested frame never pass.
    nonisolated static func accepts(isMainFrame: Bool, scheme: String, host: String, port: Int, world: String?) -> Bool {
        isMainFrame && scheme == AppHostAssets.scheme && host == AppHostAssets.host && port == 0
            && world == AppHostWebView.worldName
    }

    // MARK: WKScriptMessageHandler

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.webView === webView,
              Self.accepts(isMainFrame: message.frameInfo.isMainFrame, scheme: origin.protocol, host: origin.host,
                           port: origin.port, world: message.world.name),
              let text = message.body as? String
        else {
            events?.refused(message.frameInfo.request.url)
            return
        }
        events?.hostMessage(text)
    }

    // MARK: WKURLSchemeHandler

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let request = task.request
        guard request.httpMethod == nil || request.httpMethod == "GET",
              let asset = AppHostAssets.asset(for: request.url, mainDocument: request.mainDocumentURL),
              let file = AppHostAssets.directory?.appendingPathComponent(asset),
              let data = try? Data(contentsOf: file),
              let url = request.url
        else {
            events?.refused(request.url)
            task.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }
        let headers = [
            "Content-Type": "\(AppHostAssets.mime(of: asset)); charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
        ]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, preferences: WKWebpagePreferences) async
        -> (WKNavigationActionPolicy, WKWebpagePreferences) {
        let url = action.request.url
        let policy = AppHostNavigationPolicy.decide(
            url: url, isMainFrame: action.targetFrame?.isMainFrame ?? false, hasTarget: action.targetFrame != nil,
            hostPageLoaded: hostPageLoaded, frameLoaded: frameLoaded)
        switch policy {
        case .allowHostPage:
            hostPageLoaded = true
        case .allowFrameDocument:
            frameLoaded = true
            frameInfo = action.targetFrame
        case .deny:
            events?.refused(url)
            // A link the person followed: the core says whether it is an in-app page or a declared site.
            if action.navigationType == .linkActivated, let url { events?.linkFollowed(url) }
            preferences.allowsContentJavaScript = false
            return (.cancel, preferences)
        }
        preferences.allowsContentJavaScript = true
        return (.allow, preferences)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        response.response.url?.scheme == AppHostAssets.scheme ? .allow : .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        events?.contentProcessGone()
    }

    // MARK: WKUIDelegate

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        events?.refused(action.request.url)
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {}

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        false
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo) async -> String? {
        nil
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType) async -> WKPermissionDecision {
        .deny
    }

    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo) async -> WKPermissionDecision {
        .deny
    }
}

/// Two web views made ahead (after the first idle moment past sign-in), so an add-on view opens
/// without paying the web view's start. A view is handed out once and destroyed when its view
/// closes: never put back, never reused for another app (rule 6). Emptied on a memory warning.
@MainActor
final class AppHostPool {
    let capacity: Int
    private let make: () -> AppHostWebView
    private var ready: [AppHostWebView] = []
    private var started = false
    private var memoryObserver: NSObjectProtocol?

    init(capacity: Int = 2, make: @escaping () -> AppHostWebView = { AppHostWebView() }) {
        self.capacity = capacity
        self.make = make
        memoryObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.drain() } }
    }

    var size: Int { ready.count }

    /// Fills the pool (idempotent).
    func prewarm() {
        started = true
        while ready.count < capacity { ready.append(make()) }
    }

    /// A fresh view: one made ahead, else a new one. The pool refills on the next turn.
    func acquire() -> AppHostWebView {
        let view = ready.isEmpty ? make() : ready.removeFirst()
        if started { Task { @MainActor [weak self] in self?.prewarm() } }
        return view
    }

    /// The view's frame is done: destroyed, whatever it held.
    func release(_ view: AppHostWebView) {
        view.destroy()
    }

    /// Every prewarmed view destroyed (sign-out, memory warning).
    func drain() {
        ready.forEach { $0.destroy() }
        ready.removeAll()
        started = false
    }
}
