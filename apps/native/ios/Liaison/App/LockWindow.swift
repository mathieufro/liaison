// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit

/// Draws the app lock's cover (S19) in a window of its own, one per window scene, above the
/// alert level: sheets, alerts and confirmation dialogs the app presents live in the scene's
/// main window, so none of them can draw above the cover or take a tap while it is up.
///
/// While a scene is covered, the cover is its key window (key commands and focus from a
/// hardware keyboard go to it) and the only one accessibility sees: the cover's view is
/// modal and every other window of the scene hides its elements, so VoiceOver can neither
/// read nor activate what lies under it.
///
/// It follows UIKit's scene notifications directly (not SwiftUI's scenePhase, which lands a
/// run loop later): the cover is up before the app switcher takes its snapshot. Each scene
/// reports its own activity, so on iPad one window going away covers that window only.
@MainActor
final class LockWindow {
    static let level = UIWindow.Level.alert + 1

    private let lock: AppLock
    private var windows: [ObjectIdentifier: UIWindow] = [:]
    private var observers: [NSObjectProtocol] = []

    init(lock: AppLock) {
        self.lock = lock
    }

    /// The lock's name for a scene.
    static func id(_ scene: UIScene) -> AnyHashable { ObjectIdentifier(scene) }

    /// Starts following the scenes; call once, when the first scene is up.
    func start() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default
        let follow: [(Notification.Name, AppLock.Activity)] = [
            (UIScene.willDeactivateNotification, .inactive),
            (UIScene.didEnterBackgroundNotification, .background),
            (UIScene.didActivateNotification, .active),
        ]
        for (name, activity) in follow {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                // Posted on the main queue; the scene is only touched there.
                nonisolated(unsafe) let object = note.object
                MainActor.assumeIsolated {
                    guard let scene = object as? UIWindowScene else { return }
                    self?.activityChanged(activity, scene: scene)
                }
            })
        }
        // A scene that connects while the app is locked (a second iPad window) is covered too.
        observers.append(center.addObserver(forName: UIScene.willConnectNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.apply() }
        })
        observers.append(center.addObserver(forName: UIScene.didDisconnectNotification, object: nil, queue: .main) { [weak self] note in
            nonisolated(unsafe) let object = note.object
            MainActor.assumeIsolated {
                guard let self, let scene = object as? UIScene else { return }
                self.lock.sceneDisconnected(Self.id(scene))
                self.windows[ObjectIdentifier(scene)] = nil
            }
        })
        // SwiftUI makes its own window key (a new scene, a dismissed sheet): under the cover,
        // the cover takes it back. A window that shows up under the cover hides its elements.
        for name in [UIWindow.didBecomeKeyNotification, UIWindow.didBecomeVisibleNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                nonisolated(unsafe) let object = note.object
                MainActor.assumeIsolated {
                    guard let self, let window = object as? UIWindow else { return }
                    self.windowChanged(window)
                }
            })
        }
        observe()
    }

    private func activityChanged(_ activity: AppLock.Activity, scene: UIWindowScene) {
        let lock = self.lock
        let id = Self.id(scene)
        // The cover goes up synchronously on resign/background; the unlock prompt is async.
        if activity != .active, lock.isEnabled { show(scene) }
        Task { await lock.activityChanged(activity, scene: id) }
    }

    /// Re-renders the windows whenever the lock's cover changes.
    private func observe() {
        withObservationTracking {
            apply()
        } onChange: { [weak self] in
            Task { @MainActor in self?.observe() }
        }
    }

    private func apply() {
        for scene in scenes {
            if lock.coverVisible(in: Self.id(scene)) { show(scene) } else { hide(scene) }
        }
    }

    private var scenes: [UIWindowScene] {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    }

    private func isCover(_ window: UIWindow) -> Bool {
        windows.values.contains { $0 === window }
    }

    private func windowChanged(_ window: UIWindow) {
        guard !isCover(window), let scene = window.windowScene,
              let cover = windows[ObjectIdentifier(scene)], !cover.isHidden else { return }
        window.accessibilityElementsHidden = true
        if window.isKeyWindow { cover.makeKey() }
    }

    private func show(_ scene: UIWindowScene) {
        let cover = windows[ObjectIdentifier(scene)] ?? make(for: scene)
        for other in scene.windows where other !== cover {
            // A text field under the cover gives up the keyboard, which would draw above it.
            if cover.isHidden { other.endEditing(true) }
            other.accessibilityElementsHidden = true
        }
        guard cover.isHidden else { return }
        cover.makeKeyAndVisible()
        UIAccessibility.post(notification: .screenChanged, argument: cover.rootViewController?.view)
    }

    private func hide(_ scene: UIWindowScene) {
        guard let cover = windows[ObjectIdentifier(scene)], !cover.isHidden else { return }
        cover.isHidden = true
        for other in scene.windows where other !== cover { other.accessibilityElementsHidden = false }
        scene.windows.first { $0 !== cover && $0.windowLevel == .normal }?.makeKey()
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    private func make(for scene: UIWindowScene) -> UIWindow {
        let window = UIWindow(windowScene: scene)
        window.windowLevel = Self.level
        window.backgroundColor = .clear
        let host = UIHostingController(rootView: LockView(lock: lock).liaisonTheme())
        host.view.backgroundColor = .clear
        // Accessibility reads the cover alone, never its siblings.
        host.view.accessibilityViewIsModal = true
        window.accessibilityViewIsModal = true
        window.rootViewController = host
        window.isHidden = true
        windows[ObjectIdentifier(scene)] = window
        return window
    }
}
