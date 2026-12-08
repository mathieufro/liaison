// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

@main
struct LiaisonApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model: AppModel
    @State private var lock: AppLock
    @State private var lockWindow: LockWindow
    private let network = NetworkMonitor()

    init() {
        let (servers, cloud, lock, push) = AppEnvironment.make()
        let model = AppModel(servers: servers, cloud: cloud, push: push)
        model.backgroundTasks = UIKitBackgroundTasks()
        if let calls = AppEnvironment.makeCalls(servers: servers) {
            model.calls = calls
            model.registerVoIP = { AppCalls.bridge?.registerVoIP() }
        }
        _model = State(initialValue: model)
        _lock = State(initialValue: lock)
        _lockWindow = State(initialValue: LockWindow(lock: lock))
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if let export = AppEnvironment.stubAppHost {
                StubAppHostLaunch(export: export).preferredColorScheme(AppEnvironment.forcedColorScheme)
            } else if let page = SharedGalleryPage.fromLaunch {
                SharedGallery(page: page).preferredColorScheme(AppEnvironment.forcedColorScheme)
            } else {
                root
            }
            #else
            root
            #endif
        }
    }

    private var root: some View {
        RootView(model: model, lock: lock)
            .preferredColorScheme(AppEnvironment.forcedColorScheme)
            .perfProbe(model)
            .onAppear {
                lockWindow.start()
                model.start()
                delegate.hub.attach(model)
                // A stub launch that is offline by argument never hears the Mac's own network:
                // the path monitor's first answer (online) would clear it a moment later.
                if let forced = AppEnvironment.forcedNetwork {
                    model.setOnline(forced)
                } else {
                    network.start { [model] online in model.setOnline(online) }
                }
                AppEnvironment.applyLaunchState(model)
            }
            .onOpenURL { url in
                // A file from another app (share sheet, "Open in"): Chats, to pick its conversation.
                if url.isFileURL {
                    if SharedInbox.shared.receive(url) { model.showChats() }
                } else {
                    model.open(link: url.absoluteString)
                }
            }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                if let url = activity.webpageURL { model.open(link: url.absoluteString) }
            }
    }
}

/// Which core the app runs on: the device's (Keychain, cache, Control) or, in Debug builds
/// started with `-LiaisonStub`, the stand-in the UI tests and screenshots use.
@MainActor
enum AppEnvironment {
    static func make() -> (ServerStore, CloudSignIn, AppLock, PushCoordinator?) {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-LiaisonStub") {
            // Screenshots are the same in every time zone (CI runs in UTC).
            NSTimeZone.default = TimeZone(identifier: "UTC")!
            let defaults = UserDefaults(suiteName: "liaison.stub") ?? .standard
            defaults.removePersistentDomain(forName: "liaison.stub")
            let store = StubServerStore(signedIn: args.contains("-LiaisonStubSignedIn"), offline: args.contains("-LiaisonStubOffline"))
            return (store, StubCloudSignIn(), stubLock(args, defaults: defaults), stubPush(args, defaults: defaults))
        }
        #endif
        // S28: before the store reads anything, a fresh install drops a previous install's
        // Keychain items, and the first 2.0 launch over 1.0 moves 1.0's sessions and servers.
        let first = FirstLaunch.prepare()
        let store = LiveServerStore.device()
        let migrated = first.migrate(into: store)
        #if DEBUG
        // The add-on parity gate (`-parityServer`, `-paritySession`): its walk box's session, as a sign-in leaves it.
        ParityGateLaunch.current?.signIn(store)
        #endif
        let push = PushCoordinator(system: SystemPushSystem(), receipts: ReceiptStore.device())
        if migrated { Task { await push.didSignIn() } }
        for address in store.servers where !store.client(for: address).hasSession {
            if let client = store.client(for: address) as? LiveServerClient { Task { await client.retryPendingPushUnregister() } }
        }
        let site = CloudSite.resolve(Bundle.main.object(forInfoDictionaryKey: "LiaisonCloudSite") as? String)
        return (store, CoreCloudSignIn(site: site, attestation: AppleDeviceAttestation(site: site), deviceId: deviceId()), AppLock(), push)
    }

    /// The app's calls: the real engine on a device core; in stub launches only with
    /// `-LiaisonStubCall` (a stand-in engine on a live call), else none.
    static func makeCalls(servers: ServerStore) -> CallsController? {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-LiaisonStub") { return StubCalls.makeController(args) }
        #endif
        return AppCalls.make(servers: servers)
    }

    #if DEBUG
    /// Stub launches: `-LiaisonStubPushOffer` shows the notifications offer at once
    /// (screenshots of its moment); otherwise push is off.
    private static func stubPush(_ args: [String], defaults: UserDefaults) -> PushCoordinator? {
        guard args.contains("-LiaisonStubPushOffer") else { return nil }
        let push = PushCoordinator(system: StubPushSystem(), receipts: NoReceiptCredentials(), defaults: defaults)
        push.calmDelay = .milliseconds(300)
        return push
    }

    /// Stub launches: `-LiaisonStubAppLock` starts with the app lock on and a Face ID that
    /// accepts once (the launch) and refuses after (UI tests of the cover over dialogs).
    private static func stubLock(_ args: [String], defaults: UserDefaults) -> AppLock {
        // `-LiaisonStubNoDeviceLock`: a device without a passcode (the lock cannot turn on).
        if args.contains("-LiaisonStubNoDeviceLock") { return AppLock(defaults: defaults, authenticator: NoPasscodeAuthenticator()) }
        guard args.contains("-LiaisonStubAppLock") else { return AppLock(defaults: defaults) }
        defaults.set(true, forKey: AppLock.enabledKey)
        return AppLock(defaults: defaults, authenticator: OnceAuthenticator())
    }

    private final class NoPasscodeAuthenticator: DeviceAuthenticator {
        var canAuthenticate: Bool { false }
        func authenticate(reason: String) async -> Bool { false }
    }

    private final class OnceAuthenticator: DeviceAuthenticator {
        private var used = false
        func authenticate(reason: String) async -> Bool {
            defer { used = true }
            return !used
        }
    }
    #endif

    /// Stub launches that start on a given screen (screenshots).
    static func applyLaunchState(_ model: AppModel) {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        // `-LiaisonStubUpdateRequired`: the server answered 426 (the update screen).
        if args.contains("-LiaisonStubUpdateRequired") { model.handle(.clientUpdateRequired(minimum: nil)) }
        if let i = args.firstIndex(of: "-LiaisonStubTab"), i + 1 < args.count, let tab = AppTab(rawValue: args[i + 1]) {
            model.selectedTab = tab
        }
        // `-LiaisonStubOpen <link>`: a link opened at launch (screenshots of where it lands).
        if let i = args.firstIndex(of: "-LiaisonStubOpen"), i + 1 < args.count { model.open(link: args[i + 1]) }
        // The add-on parity gate's run (ParityGateUITests): every view of its plan, then `done`.
        ParityGateRun.shared.start(model)
        #endif
    }

    #if DEBUG
    /// `-LiaisonStub -LiaisonStubAppHost <view>`: the add-on container on its stand-in (UI tests).
    static var stubAppHost: String? {
        let args = ProcessInfo.processInfo.arguments
        guard args.contains("-LiaisonStub"), let i = args.firstIndex(of: "-LiaisonStubAppHost"), i + 1 < args.count else { return nil }
        return args[i + 1]
    }
    #endif

    /// A UI-test or screenshot launch on the stand-in core.
    static var isStub: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.arguments.contains("-LiaisonStub")
        #else
        return false
        #endif
    }

    /// `-LiaisonStubOffline` (Debug stub): the device network is down for the whole launch.
    static var forcedNetwork: Bool? {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-LiaisonStubOffline") { return false }
        #endif
        return nil
    }

    /// Stub launches can force dark mode (`-LiaisonStubDark`, screenshots).
    static var forcedColorScheme: ColorScheme? {
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-LiaisonStubDark") { return .dark }
        #endif
        return nil
    }

    /// A random id per install (Control's per-device budget); not the vendor id.
    private static func deviceId() -> String {
        let key = "liaison.native.deviceId"
        if let id = UserDefaults.standard.string(forKey: key) { return id }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: key)
        return id
    }
}
