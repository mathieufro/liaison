// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import Observation
import UIKit

/// What the container shows around (or instead of) the frame.
enum AppHostPhase: Equatable {
    /// The host page is loading, the frame not ready yet.
    case loading
    /// The frame said ready: it is drawn.
    case shown
    /// No `ready` within the timeout, the bundle did not load, or the web content process ended.
    case failed
    /// The bundle has no such view.
    case missingExport
}

/// A decision the frame asked for, waiting on the person in the host's own dialog. The app's
/// content never draws it (4.7.2 guard, rule 7). Its text is the core's capped prompt; a tap
/// carries the fingerprint of the content it was drawn with, and the core's gate decides
/// whether it counts (ACS-1: not for other content, not in the first half second).
@MainActor
final class PendingDecision: Identifiable {
    let app: String
    let approve: Bool
    let title: String
    let lines: [String]
    /// What this dialog shows ([ApprovalPrompt.fingerprint]): its identity.
    nonisolated let fingerprint: String
    private let tap: (String, Bool) -> Void

    nonisolated var id: String { fingerprint }

    init(app: String, approve: Bool, title: String, lines: [String], fingerprint: String, tap: @escaping (String, Bool) -> Void) {
        self.app = app
        self.approve = approve
        self.title = title
        self.lines = lines
        self.fingerprint = fingerprint
        self.tap = tap
    }

    convenience init(_ prompt: ApprovalPrompt, tap: @escaping (String, Bool) -> Void) {
        self.init(app: prompt.app, approve: prompt.approve, title: prompt.title, lines: prompt.lines,
                  fingerprint: prompt.fingerprint, tap: tap)
    }

    /// The person tapped Confirm (true) or Cancel on this dialog.
    func decide(_ confirmed: Bool) { tap(fingerprint, confirmed) }
}

/// A page outside Liaison the frame opened (in an in-app Safari view, never another app).
struct ExternalPage: Identifiable, Equatable {
    let url: URL
    var id: String { url.absoluteString }
}

/// A frame's `confirm` (host API 1.6): a yes/no question the host draws and names the app that
/// asks (web modules/shell/app-confirm.tsx). The frame never draws it; [answer] runs once.
@MainActor
final class HostConfirm: Identifiable {
    let app: String
    let message: String
    let destructive: Bool
    /// The app's word for Confirm (at most 40 characters), or nil: the host's own.
    let confirmLabel: String?
    private var answer: ((Bool) -> Void)?

    init(app: String, message: String, destructive: Bool, confirmLabel: String?, answer: @escaping (Bool) -> Void) {
        self.app = app
        self.message = message
        self.destructive = destructive
        self.confirmLabel = confirmLabel
        self.answer = answer
    }

    /// The person's answer (or false when the view closes); only the first counts.
    func answer(_ confirmed: Bool) {
        let answer = self.answer
        self.answer = nil
        answer?(confirmed)
    }
}

/// A file the frame handed over to save or share (`openBlob` as a download, or a type no viewer shows).
struct SharedFile: Identifiable, Equatable {
    let url: URL
    var id: String { url.absoluteString }
}

/// What add-on views leave on the device (ACS-7, ACS-8): copies of files the host showed, and
/// the add-on bundles per server. Copies go when their preview closes and at sign-out; a
/// server's bundles go at its sign-out, other servers' at a server switch.
enum AppHostFiles {
    static var fileRoot: URL { FileManager.default.temporaryDirectory.appendingPathComponent("apphost", isDirectory: true) }

    static var bundleRoot: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("apphost-bundles", isDirectory: true)
    }

    /// The add-ons' own stores (host API 1.6 `storage`), kept out of backups as the session is.
    static var storageRoot: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("apphost-storage", isDirectory: true)
    }

    /// The store of one person in one org of [origin]'s add-ons.
    static func storage(origin: String, orgId: String, userId: String) -> AppHostStorage {
        var root = storageRoot
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? root.setResourceValues(values)
        return SwiftAppHost.shared.storage(root: root.path, origin: origin, orgId: orgId, userId: userId)
    }

    /// Sign-out of [origin]: its bundles, its add-ons' stores and every shown file copy go.
    static func clearServer(_ origin: String) {
        SwiftAppHost.shared.purgeBundles(root: bundleRoot.path, origin: origin)
        SwiftAppHost.shared.purgeStorage(root: storageRoot.path, origin: origin)
        try? FileManager.default.removeItem(at: fileRoot)
    }

    /// Server switch to [origin]: the other servers' bundles and add-on stores go.
    static func keepOnly(_ origin: String) {
        SwiftAppHost.shared.keepBundlesOnly(root: bundleRoot.path, origin: origin)
        SwiftAppHost.shared.keepStorageOnly(root: storageRoot.path, origin: origin)
    }
}

/// Where Liaison itself goes for a frame's navigation calls (the app's router).
@MainActor
protocol AppHostNavigation: AnyObject {
    func navigate(_ path: String)
    /// Opens a tab type's view; false when the app knows no such tab type.
    func openTab(type: String, entityId: String, label: String) -> Bool
    /// Whether a path outside `/<app>` opens one of this app's own tab types.
    func ownsTabPath(_ path: String) -> Bool
    func openRecord(app: String, entity: String, id: String)
    func openApprovals()
    func setOpenRecord(tabType: String, entityId: String?)
    /// A slot anchor of the frame (an invoicing document's Shipment tab): its contribution as a pushed screen.
    func openSlot(_ anchor: SlotAnchor)
    func close()
}

/// One add-on view: what the frame is and what the host knows of it.
struct AppHostSpec {
    var app: String
    var title: String
    var exportName: String
    var externalHosts: [String] = []
    var serverOrigin: String
    /// The view's props as a JSON object.
    var propsText = "{}"
    var locale = "en"
    /// `light` or `dark` when the frame starts (the frame view keeps it current, [setAppearance]).
    var theme: String?
    /// The Dynamic Type size as a factor of the default (the host page carries the stylesheet).
    var fontScale = 1.0
    var path: String
    /// Org and person as a JSON object (never a token).
    var contextText: String?
    /// The contributions to the app's own slots as a JSON object (`AddOnView.slots`).
    var slotsText: String?
    /// This app's record types.
    var entities: [String] = []
    var bundle: SwiftBundle
    /// The app's own store on this device (`storage.*`, per server, org and person), or nil: refused.
    var storage: AppHostStorage?
}

/// One add-on view on iOS: the web view, its bridge, the shared core session
/// ([SwiftFrameHost]: every rule) and the iOS half of each host call.
@MainActor
@Observable
final class AppHostController {
    /// No `ready` within this: the error view with Retry.
    static let readyTimeout: Duration = .seconds(10)

    let spec: AppHostSpec
    private(set) var phase: AppHostPhase = .loading
    /// The frame's reported content height (inline frames size to it).
    private(set) var height: Double = 0
    /// The view drew nothing once it settled (a slot panel with nothing for this record): the
    /// screen says so instead of a blank page (core [FrameSessionListener.onEmpty]).
    private(set) var empty = false
    var decision: PendingDecision?
    var toast: ToastMessage?
    /// A file the host fetched, shown in Quick Look.
    private(set) var preview: URL?
    /// A page on a declared host, shown in an in-app Safari view.
    var externalPage: ExternalPage?
    /// The frame's own tab label (`tabLabel`), or nil: the view's title stays.
    private(set) var frameTitle: String?
    /// The frame's `confirm` dialog, or nil.
    private(set) var confirmation: HostConfirm?
    /// A file the frame handed over to save or share (the share sheet), or nil.
    var sharedFile: SharedFile?
    /// The record's discussion the frame shows (a discussion anchor): the bar's Discussion action.
    private(set) var discussion: DiscussionTarget?
    /// Opens a record's discussion; nil: an anchor offers nothing.
    @ObservationIgnored var discussions: DiscussionOpening?
    /// The last navigations, requests and posts the container refused (parity gate, tests): the
    /// newest [refusedKept], with the total in [refusedCount] (ACS-6: never an unbounded list).
    private(set) var refused: [String] = []
    private(set) var refusedCount = 0
    static let refusedKept = 100
    @ObservationIgnored private let gate = SwiftAppHost.shared.approvalGate()
    /// The toasts the frame asked for, newest last (the last 20; tests and the parity gate).
    @ObservationIgnored private(set) var toastLog: [String] = []

    @ObservationIgnored private let http: FrameHttpClient
    @ObservationIgnored private let kernel: AppHostKernel
    @ObservationIgnored private let entityChanges: EntityChangeSource?
    @ObservationIgnored private weak var navigation: AppHostNavigation?
    @ObservationIgnored private let openURL: ((URL) -> Void)?
    @ObservationIgnored private let timeout: Duration
    @ObservationIgnored private(set) var host: SwiftFrameHost?
    @ObservationIgnored private var send: ((String) -> Void)?
    /// The web view of the current attempt, kept while its frame runs (the pool destroys it after).
    @ObservationIgnored private var view: AppHostWebView?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private lazy var proxy = AppHostProxy(self)

    init(spec: AppHostSpec, http: FrameHttpClient, kernel: AppHostKernel, entityChanges: EntityChangeSource? = nil,
         navigation: AppHostNavigation?, readyTimeout: Duration = AppHostController.readyTimeout,
         openURL: ((URL) -> Void)? = nil) {
        self.spec = spec
        appearance = AppHostAppearance(theme: spec.theme, fontScale: spec.fontScale)
        self.http = http
        self.kernel = kernel
        self.entityChanges = entityChanges
        self.navigation = navigation
        self.openURL = openURL
        timeout = readyTimeout
    }

    var metrics: AppHostMetrics? { host?.metrics }

    /// The frame's look now: the spec's until the screen says otherwise; each attempt starts with it.
    @ObservationIgnored private(set) var appearance: AppHostAppearance

    /// The app's theme or Dynamic Type changed: the running frame follows at once.
    func setAppearance(_ next: AppHostAppearance) {
        guard next != appearance else { return }
        appearance = next
        host?.setAppearance(theme: next.theme, fontScale: next.fontScale)
    }

    /// The frame was closed (the screen left, or a screen was pushed over it): coming back starts it again.
    @ObservationIgnored private(set) var isClosed = false

    /// Starts the frame in [view] (a fresh one from the pool).
    func start(in view: AppHostWebView) {
        host?.close()
        isClosed = false
        phase = .loading
        empty = false
        let host = SwiftFrameHost(
            app: spec.app, externalHosts: spec.externalHosts, serverOrigin: spec.serverOrigin, exportName: spec.exportName,
            propsText: spec.propsText, locale: spec.locale, theme: appearance.theme, fontScale: appearance.fontScale,
            hostOrigin: AppHostAssets.origin,
            path: spec.path, contextText: spec.contextText, slotsText: spec.slotsText, entities: spec.entities, bundle: spec.bundle, http: http,
            kernel: kernel, entityChanges: entityChanges, chrome: proxy, listener: proxy,
            post: { [weak self] text in MainActor.assumeIsolated { self?.send?(text) } }, storage: spec.storage)
        self.host = host
        self.view = view
        send = view.start(events: proxy)
        timer?.cancel()
        let timeout = self.timeout
        timer = Task { [weak self] in
            try? await Task.sleep(for: timeout)
            guard !Task.isCancelled, let self, self.phase == .loading else { return }
            self.phase = .failed
        }
    }

    /// Retry asked: the next attempt's view is loading.
    func prepareRetry() {
        host?.close()
        host = nil
        send = nil
        view = nil
        phase = .loading
    }

    /// Ends the frame: session closed, a pending dialog answered "no", a shown file's copy
    /// deleted. The caller releases the view.
    func close() {
        isClosed = true
        gate.cancel()
        decision = nil
        confirmation?.answer(false)
        confirmation = nil
        previewClosed()
        sharedFileClosed()
        timer?.cancel()
        host?.close()
        host = nil
        send = nil
        view = nil
    }

    // MARK: Events (through the proxy, on the main thread)

    fileprivate func hostMessage(_ text: String) { host?.onPageMessage(raw: text) }

    /// A link the frame followed (the web view denied it): the core says where, if anywhere, it
    /// goes (a tap of the person in the last second, within the frame's calls budget).
    func linkFollowed(_ url: URL) {
        guard let target = host?.linkTarget(url: url.absoluteString, assetOrigin: AppHostAssets.origin) else { return }
        if let path = target.inAppPath { navigation?.navigate(path) }
        if let external = target.externalUrl, let url = URL(string: external) { present(url) }
    }

    /// The person touched the web view (seen by the view; the page cannot fake it).
    func userGesture() { host?.noteUserGesture() }

    func refusedRequest(_ url: URL?) {
        refusedCount += 1
        refused.append(String((url?.absoluteString ?? "").prefix(200)))
        if refused.count > Self.refusedKept { refused.removeFirst(refused.count - Self.refusedKept) }
    }

    /// An https page the core allowed: an in-app Safari view (SFSafariViewController), so a
    /// declared host's universal link never hands the person to another app.
    private func present(_ url: URL) {
        if let openURL { openURL(url) } else { externalPage = ExternalPage(url: url) }
    }

    fileprivate func contentProcessGone() {
        host?.close()
        host = nil
        phase = .failed
    }

    fileprivate func ready() {
        timer?.cancel()
        phase = .shown
    }

    fileprivate func setHeight(_ value: Double) { height = value }

    fileprivate func setEmpty(_ value: Bool) { empty = value }

    /// A discussion anchor came or went (core FrameSession.onDiscussionAnchor).
    func setDiscussion(_ target: DiscussionTarget?) { discussion = discussions == nil ? nil : target }

    /// The Discussion action: the record's thread opens (made the first time); a refusal is a toast.
    func openDiscussion() async {
        guard let target = discussion, let discussions else { return }
        switch await discussions.openDiscussion(app: target.app, entityType: target.entityType, entityId: target.entityId) {
        case .thread(let id): navigation?.navigate("/threads/\(id)")
        case .refused(let key): showToast(CNT.text(key), "error")
        }
    }

    fileprivate func missingExport() { phase = .missingExport }

    fileprivate func loadFailed() { phase = .failed }

    fileprivate func closeRequested() { navigation?.close() }

    fileprivate func slotAnchor(_ anchor: SlotAnchor) { navigation?.openSlot(anchor) }

    // MARK: Host calls

    fileprivate func navigate(_ path: String) { navigation?.navigate(path) }

    fileprivate func openTab(_ type: String, _ entityId: String, _ label: String) -> Bool {
        navigation?.openTab(type: type, entityId: entityId, label: label) ?? false
    }

    fileprivate func ownsTabPath(_ path: String) -> Bool { navigation?.ownsTabPath(path) ?? false }

    fileprivate func showToast(_ message: String, _ variant: String) {
        toastLog = Array((toastLog + [message]).suffix(20))
        toast = ToastMessage(text: message, systemImage: variant == "error" ? "exclamationmark.circle" : "checkmark")
    }

    fileprivate func setOpenRecord(_ tabType: String, _ entityId: String?) {
        navigation?.setOpenRecord(tabType: tabType, entityId: entityId)
    }

    fileprivate func openExternal(_ url: String) {
        if let url = URL(string: url) { present(url) }
    }

    /// The app's own connection is connected from its settings page, where the host draws every step.
    fileprivate func openAppSettings(_ app: String) { navigation?.navigate("/settings/apps/\(app)") }

    /// [filename] comes from the core: the app's name with the extension of the server's
    /// content type, so Quick Look picks its viewer from the verified type (ACS-7); markup
    /// types never get here. The copy lives in a folder of its own, deleted when the preview
    /// closes, the view closes, or the person signs out.
    func showFile(_ data: Data, _ filename: String) {
        previewClosed()
        if let file = copy(data, filename) { preview = file }
    }

    /// `openBlob`: a type a viewer shows opens in Quick Look like a host-fetched file; a download
    /// (or any other type, already opaque bytes from the core) goes to the share sheet, where the
    /// person saves or sends it. Never rendered as markup.
    func openBlob(_ data: Data, _ filename: String, download: Bool) {
        guard download else { return showFile(data, filename) }
        sharedFileClosed()
        if let file = copy(data, filename) { sharedFile = SharedFile(url: file) }
    }

    /// A copy of bytes for the preview or the share sheet, in a folder of its own.
    private func copy(_ data: Data, _ filename: String) -> URL? {
        let safe = String(filename.map { $0.isLetter || $0.isNumber || "._ -".contains($0) ? $0 : "_" }.prefix(120))
            .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        let dir = AppHostFiles.fileRoot.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = dir.appendingPathComponent(safe.isEmpty ? "document.bin" : safe)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
            return file
        } catch {
            try? FileManager.default.removeItem(at: dir)
            toast = ToastMessage(text: String(localized: "native.appHost.fileFailed"), systemImage: "exclamationmark.circle")
            return nil
        }
    }

    /// The share sheet went away: its copy is deleted.
    func sharedFileClosed() {
        guard let file = sharedFile else { return }
        sharedFile = nil
        try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent())
    }

    /// `tabLabel`: the frame names its view (the core trimmed and capped it).
    fileprivate func setFrameTitle(_ label: String) { frameTitle = label }

    /// `confirm`: one dialog at a time; a second one (or one while an approval is open) is "no".
    func confirm(_ app: String, _ message: String, _ destructive: Bool, _ confirmLabel: String?,
                 _ answer: @escaping (Bool) -> Void) {
        guard confirmation == nil, decision == nil, host != nil else { return answer(false) }
        confirmation = HostConfirm(app: app, message: message, destructive: destructive, confirmLabel: confirmLabel) {
            [weak self] confirmed in
            self?.confirmation = nil
            answer(confirmed)
        }
    }

    /// D31: a tapped link to a host the app does not declare opens after the same dialog, naming the host.
    func confirmOpenLink(_ app: String, _ host: String, _ answer: @escaping (Bool) -> Void) {
        let message = String(format: String(localized: "app-frame.openLink.message"), host)
        confirm(app, message, false, String(localized: "app-frame.openLink.open"), answer)
    }

    /// The person answered the frame's `confirm` dialog.
    func answerConfirm(_ confirmed: Bool) { confirmation?.answer(confirmed) }

    /// `copyText`, after a tap in the frame (the core checked it): the system pasteboard.
    fileprivate func copyText(_ text: String) -> Bool {
        UIPasteboard.general.string = text
        return true
    }

    /// The Quick Look preview went away: its copy is deleted.
    func previewClosed() {
        guard let file = preview else { return }
        preview = nil
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }

    /// While a dialog is open a new request is refused ([answer] nil at once): the open dialog
    /// never changes under the person's finger (ACS-1).
    fileprivate func confirmApproval(_ prompt: ApprovalPrompt, _ answer: @escaping (String?) -> Void) {
        let fingerprint = prompt.fingerprint
        let opened = gate.open(prompt: prompt) { confirmed in
            answer(confirmed.boolValue ? fingerprint : nil)
        }
        guard opened else { return answer(nil) }
        decision = PendingDecision(prompt) { [weak self] fingerprint, confirm in self?.decide(fingerprint: fingerprint, confirm: confirm) }
    }

    /// The person tapped Confirm or Cancel on the dialog drawn for [fingerprint]: the core's gate
    /// decides whether it counts.
    func decide(fingerprint: String, confirm: Bool) {
        gate.tap(fingerprint: fingerprint, confirm: confirm)
        if gate.current == nil { decision = nil }
    }

    /// How long the open dialog's Confirm stays inert, in ms.
    var msUntilArmed: Int64 { gate.msUntilArmed() }

    fileprivate func openRecord(_ app: String, _ entity: String, _ id: String) {
        navigation?.openRecord(app: app, entity: entity, id: id)
    }

    fileprivate func openApprovals() { navigation?.openApprovals() }
}

/// The controller as the core and the web view see it: Kotlin protocols need an NSObject, and
/// both call on the main thread.
private final class AppHostProxy: NSObject, SwiftAppHostChrome, SwiftFrameListener, AppHostWebEvents, @unchecked Sendable {
    private weak var controller: AppHostController?

    init(_ controller: AppHostController) { self.controller = controller }

    private func onMain<T: Sendable>(_ fallback: T, _ body: @MainActor (AppHostController) -> T) -> T {
        MainActor.assumeIsolated { controller.map(body) ?? fallback }
    }

    // AppHostWebEvents
    func hostMessage(_ text: String) { onMain(()) { $0.hostMessage(text) } }
    func linkFollowed(_ url: URL) { onMain(()) { $0.linkFollowed(url) } }
    func refused(_ url: URL?) { onMain(()) { $0.refusedRequest(url) } }
    func userGesture() { onMain(()) { $0.userGesture() } }
    func contentProcessGone() { onMain(()) { $0.contentProcessGone() } }

    // SwiftFrameListener
    func onReady() { onMain(()) { $0.ready() } }
    func onFirstRender() {}
    func onHeight(height: Double) { onMain(()) { $0.setHeight(height) } }
    func onEmpty(empty: Bool) { onMain(()) { $0.setEmpty(empty) } }
    func onMissingExport() { onMain(()) { $0.missingExport() } }
    func onLoadFailed(message: String) { onMain(()) { $0.loadFailed() } }
    func onCloseRequested() { onMain(()) { $0.closeRequested() } }
    func onSlotAnchor(anchor: SlotAnchor) { onMain(()) { $0.slotAnchor(anchor) } }
    func onDiscussionAnchor(anchor: DiscussionAnchor?) {
        // Plain strings across to the main thread (a Kotlin object is not Sendable).
        let target = anchor.map { DiscussionTarget(app: $0.app, entityType: $0.entityType, entityId: $0.entityId) }
        onMain(()) { $0.setDiscussion(target) }
    }

    // SwiftAppHostChrome
    func navigate(path: String) { onMain(()) { $0.navigate(path) } }
    func openTab(type: String, entityId: String, label: String) -> Bool { onMain(false) { $0.openTab(type, entityId, label) } }
    func ownsTabPath(path: String) -> Bool { onMain(false) { $0.ownsTabPath(path) } }
    func toast(message: String, variant: String) { onMain(()) { $0.showToast(message, variant) } }
    func setOpenRecord(tabType: String, entityId: String?) { onMain(()) { $0.setOpenRecord(tabType, entityId) } }
    func openExternal(url: String) { onMain(()) { $0.openExternal(url) } }
    func openAppSettings(app: String) { onMain(()) { $0.openAppSettings(app) } }
    func showFile(bytes: Data, contentType: String, filename: String) { onMain(()) { $0.showFile(bytes, filename) } }
    func confirmApproval(prompt: ApprovalPrompt, answer: @escaping (String?) -> Void) {
        // The core's continuation: resumed once, on the main thread (where the dialog answers).
        nonisolated(unsafe) let answer = answer
        nonisolated(unsafe) let prompt = prompt
        let deliver: @Sendable (String?) -> Void = { answer($0) }
        guard let controller else { return deliver(nil) }
        MainActor.assumeIsolated { controller.confirmApproval(prompt, deliver) }
    }
    func openRecord(app: String, entity: String, id: String) { onMain(()) { $0.openRecord(app, entity, id) } }
    func openApprovals() { onMain(()) { $0.openApprovals() } }
    func closeView() { onMain(()) { $0.closeRequested() } }
    func setTitle(label: String) { onMain(()) { $0.setFrameTitle(label) } }
    func confirm(app: String, message: String, destructive: Bool, confirmLabel: String?, answer: @escaping (KotlinBoolean) -> Void) {
        // The core's continuation: resumed once, on the main thread (where the dialog answers).
        nonisolated(unsafe) let answer = answer
        let deliver: @Sendable (Bool) -> Void = { answer(KotlinBoolean(bool: $0)) }
        guard let controller else { return deliver(false) }
        MainActor.assumeIsolated { controller.confirm(app, message, destructive, confirmLabel, deliver) }
    }
    func confirmOpenLink(app: String, host: String, answer: @escaping (KotlinBoolean) -> Void) {
        nonisolated(unsafe) let answer = answer
        let deliver: @Sendable (Bool) -> Void = { answer(KotlinBoolean(bool: $0)) }
        guard let controller else { return deliver(false) }
        MainActor.assumeIsolated { controller.confirmOpenLink(app, host, deliver) }
    }
    func openBlob(bytes: Data, contentType: String, filename: String, download: Bool) {
        onMain(()) { $0.openBlob(bytes, filename, download: download) }
    }
    func putOnPasteboard(text: String) -> Bool { onMain(false) { $0.copyText(text) } }
}
