// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
// Debug builds only: a Release build never compiles this file's code, so nothing in a shipped app
// reads the parity gate's launch arguments or writes a session from them
// (LiaisonTests/Parity/ParityHarnessGuardTests).
import Foundation
@preconcurrency import LiaisonCore
import UIKit
import WebKit

/// The add-on parity gate's run inside the app (T6.4; plan `scripts/native-parity-gate-plan.ts`,
/// contract apps/native/parity/README.md). `ParityGateUITests` launches the app with
/// `-parityServer <origin> -paritySession <refresh token> -parityPlan <host path> [-parityOnly <app>]`;
/// the app signs in with the session as a sign-in leaves it, opens each view of the plan by the
/// server's own web link, waits for the first render or 10 s, reads the frame's
/// [AppHostMetrics] through [AppHostProbe], takes one snapshot of the web view, lets the view's
/// calls settle (every call answered and 1.5 s quiet, at most 8 s: the Android harness's rule),
/// and writes one NDJSON line to `Documents/parity/parity-gate.ndjson` (pulled with
/// `simctl get_app_container`). Each app's first tab is then opened `warmRepeats` more times.
/// It judges nothing: the plan script's `judge` does, the same for both platforms.
struct ParityGateLaunch: Equatable {
    let server: String
    let session: String
    let plan: String
    let only: String?
    /// A walk (WalkShotsUITests, `-parityWalkDwellMs <ms>`): each settled view stays on screen this
    /// long as `settled i/n`, so the test's screenshot is of that view and never of the next one.
    var walkDwellMs: Int = 0

    /// The launch arguments, or nil when this is not a parity gate run.
    static var current: ParityGateLaunch? {
        let args = ProcessInfo.processInfo.arguments
        func value(_ name: String) -> String? {
            guard let i = args.firstIndex(of: "-\(name)"), i + 1 < args.count else { return nil }
            let v = args[i + 1]
            return v.isEmpty ? nil : v
        }
        guard let server = value("parityServer"), let session = value("paritySession"), let plan = value("parityPlan") else { return nil }
        return ParityGateLaunch(server: server, session: session, plan: plan, only: value("parityOnly"),
                                walkDwellMs: value("parityWalkDwellMs").flatMap(Int.init) ?? 0)
    }

    /// The box's session in the app's own store, as a sign-in leaves it; the box is the current server.
    @MainActor
    func signIn(_ store: LiveServerStore) {
        guard let origin = LiveServerStore.origin(server) else {
            ParityGateRun.shared.status = "failed: parityServer \(server) is not a server origin"
            return
        }
        store.adopt(origin: origin, name: "Parity gate", refreshToken: session)
        store.makeCurrent(origin: origin)
    }
}

/// The run: one at a time, on the main actor (the frames' sessions live there).
@MainActor
final class ParityGateRun {
    static let shared = ParityGateRun()

    /// `idle`, `running i/n`, `settled i/n` (a walk only: view i is open and settled), `holding i/n`,
    /// `done`, or `failed: <why>` (the UI test waits for `done`).
    var status = "idle" {
        didSet { label?.text = status; label?.accessibilityLabel = status }
    }

    /// Where the UI test reads [status]: a small window of its own above the app (only in a gate run).
    private var window: UIWindow?
    private var label: UILabel?

    private var started = false
    private var probes: [FrameProbe] = []

    static let viewTimeoutMs: Int64 = 10_000
    static let pollMs = 50
    static let settleQuietMs: Int64 = 1_500
    static let settleMaxMs: Int64 = 8_000

    /// Starts the run once the app is up (no arguments: nothing happens).
    func start(_ model: AppModel) {
        guard !started, let launch = ParityGateLaunch.current else { return }
        started = true
        showStatus()
        if status.hasPrefix("failed") { return }
        status = "running"
        Task { @MainActor in
            do {
                try await run(launch, model)
                status = "done"
            } catch {
                status = "failed: \(error.localizedDescription)"
                try? write(["type": "error", "message": "\(error.localizedDescription)"])
            }
        }
    }

    private func showStatus() {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .statusBar + 1
        window.isUserInteractionEnabled = false
        window.frame = CGRect(x: 0, y: scene.screen.bounds.height - 60, width: 220, height: 20)
        let label = UILabel(frame: window.bounds)
        label.font = .preferredFont(forTextStyle: .caption2)
        label.backgroundColor = UIColor.systemBackground.withAlphaComponent(0.7)
        label.accessibilityIdentifier = "parity-gate-status"
        label.text = status
        label.accessibilityLabel = status
        let host = UIViewController()
        host.view.addSubview(label)
        window.rootViewController = host
        window.isHidden = false
        self.window = window
        self.label = label
    }

    private var out: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("parity", isDirectory: true)
    }

    private var ndjson: URL { out.appendingPathComponent("parity-gate.ndjson") }

    private func run(_ launch: ParityGateLaunch, _ model: AppModel) async throws {
        try? FileManager.default.removeItem(at: out)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let planData = try Data(contentsOf: URL(fileURLWithPath: launch.plan))
        guard let plan = try JSONSerialization.jsonObject(with: planData) as? [String: Any],
              let all = plan["views"] as? [[String: Any]] else { throw ParityError("the plan has no views") }
        let warm = plan["warmRepeats"] as? Int ?? 3
        let views = all.filter { launch.only == nil || ($0["app"] as? String) == launch.only }

        // Signed in on the box, its add-on list read.
        let signedIn = await waitUntil(ms: 90_000) { model.phase == .signedIn && model.addOns != nil }
        guard signedIn, let origin = model.current?.origin else { throw ParityError("not signed in on \(launch.server) after 90 s") }
        // The list, read again a few times while the session settles; the last error is reported.
        var lastError = "no add-ons model"
        for _ in 0..<5 {
            await model.addOns?.ensureLoaded()
            if model.addOns?.directory != nil { break }
            do {
                _ = try await model.addOns?.service.directory()
            } catch {
                lastError = "\(error)"
            }
            try? await Task.sleep(for: .seconds(3))
        }
        guard model.addOns?.directory != nil else { throw ParityError("the add-on list did not load: \(lastError.prefix(600))") }

        AppHostProbe.shared.onOpened = { [weak self] probe in
            MainActor.assumeIsolated { self?.probes.append(probe) }
        }
        defer { AppHostProbe.shared.onOpened = nil }

        try write([
            "type": "run", "platform": "ios", "device": Self.device, "server": origin,
            "startedAt": Self.nowMs(), "views": views.count,
        ])
        var firstOfApp: [(String, [String: Any])] = []
        for (i, view) in views.enumerated() {
            status = "running \(i + 1)/\(views.count)"
            let id = view["id"] as? String ?? ""
            let app = view["app"] as? String ?? ""
            let gap = view["seedGap"] as? String
            guard gap == nil, let path = view["path"] as? String else {
                // Never a skip: the line says why it did not run, and the judge counts it red.
                try write(["type": "view", "id": id, "app": app, "open": 1, "notRun": gap ?? "no path"])
                continue
            }
            try write(await open(model, origin: origin, view: view, path: path, n: 1, warm: false))
            // A walk's screenshot of this view: taken while `settled i/n` shows, before the next view opens.
            if launch.walkDwellMs > 0 {
                status = "settled \(i + 1)/\(views.count)"
                try? await Task.sleep(for: .milliseconds(min(launch.walkDwellMs, 30_000)))
            }
            // A walk (WalkShotsUITests) may keep a view on screen to tap on from it: `holdMs`.
            if let hold = view["holdMs"] as? Int, hold > 0 {
                status = "holding \(i + 1)/\(views.count)"
                try? await Task.sleep(for: .milliseconds(min(hold, 180_000)))
            }
            if view["kind"] as? String == "tab", !firstOfApp.contains(where: { $0.0 == app }) { firstOfApp.append((app, view)) }
        }
        // Warm first render: the same app version opened again (pool prewarmed, bundle cached).
        for (_, view) in firstOfApp {
            guard let path = view["path"] as? String else { continue }
            for n in 2...(warm + 1) {
                status = "warm \(view["id"] as? String ?? "") \(n)"
                try write(await open(model, origin: origin, view: view, path: path, n: n, warm: true))
            }
        }
        closeEverything(model)
        try write(["type": "end", "endedAt": Self.nowMs()])
    }

    /// Back to every tab's root, nothing presented (a preview, a share sheet or a page a view
    /// opened): the open view's frame closes before the next one opens, on screen.
    private func closeEverything(_ model: AppModel) {
        for tab in AppTab.allCases { model.setPath([], for: tab) }
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            for window in scene.windows where window !== self.window {
                window.rootViewController?.presentedViewController?.dismiss(animated: false)
            }
        }
    }

    private func open(_ model: AppModel, origin: String, view: [String: Any], path: String, n: Int, warm: Bool) async -> [String: Any] {
        let id = view["id"] as? String ?? ""
        let app = view["app"] as? String ?? ""
        closeEverything(model)
        try? await Task.sleep(for: .milliseconds(400))
        let before = probes.count
        let dispatchAt = Self.nowMs()
        model.open(link: origin + path)
        // The view's own frame: the first new one of this app (a slot card of another app may open too).
        var probe: FrameProbe?
        while Self.nowMs() < dispatchAt + Self.viewTimeoutMs {
            probe = probes.dropFirst(before).first { $0.app == app }
            if let m = probe?.metrics, m.firstRenderAt != nil || m.missingExport || m.loadFailure != nil { break }
            try? await Task.sleep(for: .milliseconds(Self.pollMs))
        }
        // Calls made on load: every one answered and nothing new for a while (a view draws its
        // loading state first: its first render comes before its answers). The screenshot is of
        // the settled view: a view whose first paint is an empty white page while its data loads
        // is not blank, one still white once its calls are answered is.
        if let probe { await settle(probe) }
        var shot: (String, Bool)?
        if probe?.metrics.firstRenderAt != nil { shot = await screenshot(id: id, n: n) }
        var line: [String: Any] = [
            "type": "view", "id": id, "app": app, "kind": view["kind"] as? String ?? "", "path": path, "open": n,
            "warm": warm, "dispatchAt": dispatchAt,
        ]
        guard let probe else {
            line["noFrame"] = true
            return line
        }
        let m = probe.metrics
        func since(_ at: KotlinLong?) -> Any { at.map { $0.int64Value - dispatchAt } ?? NSNull() }
        line["exportName"] = probe.exportName
        line["readyMs"] = since(m.readyAt)
        line["initMs"] = since(m.initAt)
        line["firstRenderMs"] = since(m.firstRenderAt)
        line["height"] = m.height
        line["callsReceived"] = Int(m.callsReceived)
        line["callsAnswered"] = Int(m.callsAnswered)
        line["unansweredHostCalls"] = Int(m.unansweredCalls)
        line["pendingCalls"] = m.pending
        line["frameErrors"] = Int(m.frameErrors)
        line["missingExport"] = m.missingExport
        line["loadFailure"] = m.loadFailure ?? NSNull()
        line["dropped"] = Dictionary(uniqueKeysWithValues: m.dropped.map { ($0.key.wire, $0.value.intValue) })
        line["calls"] = m.outcomes.map { o -> [String: Any] in
            var c: [String: Any] = ["method": o.method, "ok": o.ok]
            if let reason = o.reason { c["reason"] = String(reason.prefix(200)) }
            if o.legacy { c["legacy"] = true }
            return c
        }
        line["screenshot"] = shot?.0 ?? NSNull()
        line["screenshotUniform"] = shot.map { $0.1 as Any } ?? NSNull()
        return line
    }

    /// Until every call is answered and no answer came for [settleQuietMs], at most [settleMaxMs].
    private func settle(_ probe: FrameProbe) async {
        let end = Self.nowMs() + Self.settleMaxMs
        var last = -1
        var quietSince = Self.nowMs()
        while Self.nowMs() < end {
            let m = probe.metrics
            let count = m.outcomes.count
            if count != last {
                last = count
                quietSince = Self.nowMs()
            } else if m.unansweredCalls == 0 && Self.nowMs() - quietSince >= Self.settleQuietMs {
                return
            }
            try? await Task.sleep(for: .milliseconds(Self.pollMs))
        }
    }

    /// One PNG of the shown web view (half size) and whether it is a single colour: a blank frame.
    /// The web view's own pixels, so the native title bar never makes a blank frame look drawn.
    private func screenshot(id: String, n: Int) async -> (String, Bool)? {
        guard let web = Self.visibleWebView(), let image = try? await web.takeSnapshot(configuration: nil) else { return nil }
        let uniform = Self.isUniform(image)
        let name = "\(id.map { $0.isLetter || $0.isNumber || "._-".contains($0) ? $0 : "_" }.map(String.init).joined())-\(n).png"
        let size = CGSize(width: max(1, image.size.width / 2), height: max(1, image.size.height / 2))
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let png = small.pngData() else { return nil }
        try? png.write(to: out.appendingPathComponent(name))
        return (name, uniform)
    }

    /// The largest web view on screen (the add-on view's frame).
    private static func visibleWebView() -> WKWebView? {
        func all(_ view: UIView) -> [WKWebView] {
            (view as? WKWebView).map { [$0] } ?? view.subviews.flatMap(all)
        }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).filter { !$0.isHidden }
        return windows.flatMap(all)
            .filter { $0.window != nil && !$0.isHidden && $0.bounds.width > 0 && $0.bounds.height > 0 }
            .max { $0.bounds.width * $0.bounds.height < $1.bounds.width * $1.bounds.height }
    }

    /// Every cell the same colour once the image is averaged down to 40 x 80: a page with only a
    /// line of small text still differs somewhere (point samples can miss thin text), a white page does not.
    static func isUniform(_ image: UIImage) -> Bool {
        guard let cg = image.cgImage else { return true }
        let w = 40, h = 80
        var pixels = [UInt32](repeating: 0, count: w * h)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let ctx = CGContext(data: buffer.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            ctx.interpolationQuality = .high
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn, let first = pixels.first else { return true }
        return pixels.allSatisfy { $0 == first }
    }

    private func waitUntil(ms: Int64, _ condition: () -> Bool) async -> Bool {
        let end = Self.nowMs() + ms
        while Self.nowMs() < end {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return condition()
    }

    private func write(_ line: [String: Any]) throws {
        var data = try JSONSerialization.data(withJSONObject: line, options: [.sortedKeys])
        data.append(0x0A)
        if let handle = try? FileHandle(forWritingTo: ndjson) {
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
        } else {
            try data.write(to: ndjson)
        }
    }

    static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    private static var device: String {
        let env = ProcessInfo.processInfo.environment
        let model = env["SIMULATOR_MODEL_IDENTIFIER"].map { " (\($0))" } ?? ""
        return "\(env["SIMULATOR_DEVICE_NAME"] ?? UIDevice.current.model)\(model) iOS \(UIDevice.current.systemVersion)"
    }
}

private struct ParityError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

#endif
