// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LocalAuthentication
import Observation

/// Face ID (or the passcode) in front of the app (S19). The setting is a per-device
/// preference (UserDefaults); unlocking uses LocalAuthentication only, for nothing else.
@MainActor
protocol DeviceAuthenticator: AnyObject {
    func authenticate(reason: String) async -> Bool
    /// The device can be asked at all: it has a passcode (and so Face ID or Touch ID, or the
    /// passcode alone). Without one the lock cannot turn on, and You says why (P2W-7).
    var canAuthenticate: Bool { get }
}

extension DeviceAuthenticator {
    var canAuthenticate: Bool { true }
}

final class SystemAuthenticator: DeviceAuthenticator {
    var canAuthenticate: Bool {
        var error: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
    }

    func authenticate(reason: String) async -> Bool {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }
}

/// The lock's state machine. The cover is drawn by `LockWindow` in a window of its own above
/// every other window of each scene, so nothing the app presents (sheets, alerts,
/// confirmation dialogs) shows above it, and the app switcher's snapshot shows the cover: it
/// goes up over a scene as soon as that scene stops being active.
///
/// Activity is tracked per scene (iPad windows): the app locks only when every scene is in
/// the background, so sending one window away never locks a window still in use, and the
/// first scene to come back after a lock asks for Face ID.
@Observable
@MainActor
final class AppLock {
    static let enabledKey = "liaison.native.appLock"
    /// The scene of a single-window app (and of the tests that drive one).
    static let soleScene: AnyHashable = "sole"

    /// Where a scene stands, as UIKit says it.
    enum Activity: Equatable, Sendable {
        case active
        /// Resigned active: the app switcher, Control Center, a system prompt (Face ID itself).
        case inactive
        case background
    }

    private let defaults: UserDefaults
    private let authenticator: DeviceAuthenticator
    private(set) var isEnabled: Bool
    private(set) var isLocked: Bool
    private(set) var failed = false
    private var scenes: [AnyHashable: Activity] = [:]
    private var authenticating = false
    /// Ask at the next activation: true after a cold start or a trip to the background, and
    /// false once asked, so a cancelled Face ID (which itself deactivates and reactivates the
    /// app) does not ask again in a loop; the cover's Unlock button asks then.
    private var promptOnActivation: Bool

    init(defaults: UserDefaults = .standard, authenticator: DeviceAuthenticator = SystemAuthenticator()) {
        self.defaults = defaults
        self.authenticator = authenticator
        isEnabled = defaults.bool(forKey: Self.enabledKey)
        isLocked = defaults.bool(forKey: Self.enabledKey)
        promptOnActivation = defaults.bool(forKey: Self.enabledKey)
    }

    private var reason: String { String(localized: "native.appLock.reason") }

    /// The app as a whole: active while any scene is, in the background once every scene is.
    var activity: Activity {
        if scenes.isEmpty || scenes.values.contains(.active) { return .active }
        return scenes.values.contains(.inactive) ? .inactive : .background
    }

    /// The cover is up over every scene: locked, or the lock is on and no scene is in front.
    var coverVisible: Bool { isLocked || (isEnabled && activity != .active) }

    /// The cover is up over this scene: locked, or the lock is on and this scene is not in
    /// front (its app switcher snapshot shows the cover, never the content).
    func coverVisible(in scene: AnyHashable) -> Bool {
        isLocked || (isEnabled && (scenes[scene] ?? activity) != .active)
    }

    /// The device has a passcode, so the lock can turn on (read when You draws it, so a
    /// passcode set in Settings counts as soon as the person is back).
    var isAvailable: Bool { authenticator.canAuthenticate }

    /// Turning the lock on asks for Face ID first, so a user cannot lock themselves out.
    func setEnabled(_ enabled: Bool) async {
        if enabled {
            guard isAvailable else { return }
            guard await authenticator.authenticate(reason: reason) else { return }
        }
        isEnabled = enabled
        defaults.set(enabled, forKey: Self.enabledKey)
        if !enabled {
            isLocked = false
            failed = false
        }
    }

    /// UIKit's activity of a scene changed. The app locks once every scene is in the
    /// background; the first activation after that (or after a cold start) asks at once.
    func activityChanged(_ next: Activity, scene: AnyHashable = AppLock.soleScene) async {
        scenes[scene] = next
        switch next {
        case .inactive:
            return
        case .background:
            if isEnabled, activity == .background {
                isLocked = true
                promptOnActivation = true
            }
        case .active:
            guard isLocked, promptOnActivation else { return }
            promptOnActivation = false
            await unlock()
        }
    }

    /// A scene is gone (its iPad window closed): it no longer counts.
    func sceneDisconnected(_ scene: AnyHashable) {
        scenes[scene] = nil
    }

    /// Asks for Face ID (the cover's Unlock button, or the activation after a background).
    func unlock() async {
        guard isLocked, !authenticating else { return }
        authenticating = true
        defer { authenticating = false }
        if await authenticator.authenticate(reason: reason) {
            isLocked = false
            failed = false
        } else {
            failed = true
        }
    }
}
