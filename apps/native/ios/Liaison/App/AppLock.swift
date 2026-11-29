// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import LocalAuthentication
import Observation

/// Face ID (or the passcode) in front of the app (S19). The setting is a per-device
/// preference (UserDefaults); unlocking uses LocalAuthentication only, for nothing else.
@MainActor
protocol DeviceAuthenticator: AnyObject {
    func authenticate(reason: String) async -> Bool
}

final class SystemAuthenticator: DeviceAuthenticator {
    func authenticate(reason: String) async -> Bool {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return false }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }
}

@Observable
@MainActor
final class AppLock {
    static let enabledKey = "liaison.native.appLock"

    private let defaults: UserDefaults
    private let authenticator: DeviceAuthenticator
    private(set) var isEnabled: Bool
    private(set) var isLocked: Bool
    private(set) var failed = false
    private var authenticating = false

    init(defaults: UserDefaults = .standard, authenticator: DeviceAuthenticator = SystemAuthenticator()) {
        self.defaults = defaults
        self.authenticator = authenticator
        isEnabled = defaults.bool(forKey: Self.enabledKey)
        isLocked = defaults.bool(forKey: Self.enabledKey)
    }

    private var reason: String { String(localized: "native.appLock.reason") }

    /// Turning the lock on asks for Face ID first, so a user cannot lock themselves out.
    func setEnabled(_ enabled: Bool) async {
        if enabled {
            guard await authenticator.authenticate(reason: reason) else { return }
        }
        isEnabled = enabled
        defaults.set(enabled, forKey: Self.enabledKey)
    }

    /// The app went to the background.
    func didEnterBackground() {
        if isEnabled { isLocked = true }
    }

    /// The app is active again: ask at once.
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
