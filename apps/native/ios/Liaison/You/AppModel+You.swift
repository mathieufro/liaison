// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// You's actions on the app: the server list and the account deletion.
extension AppModel {
    /// You > Servers: a signed-in server shows its tabs at once; a signed-out one opens
    /// its sign-in, with a way back to where the app was.
    func switchServer(to address: ServerAddress) {
        guard address != current || phase != .signedIn else { return }
        if servers.client(for: address).hasSession {
            client?.closeRealtime()
            enter(address)
        } else {
            // Cancel returns to the server the app was on (`current` stays it until a sign-in).
            leaveToSignIn()
            onboarding.reset(for: address)
            onboarding.canCancel = !signedInServers.isEmpty
        }
    }

    /// The deletion calls of the current server, when it has them.
    var accountDeleting: AccountDeleting? { client as? AccountDeleting }

    /// The account is gone (S15): the core already forgot the session; leave the
    /// workspace's screens and keep the notice for the sign-in screen.
    func accountDeleted(_ outcome: DeletionOutcome) {
        guard let address = current else { return }
        pendingDeletionCheck = nil
        deletionNotice = DeletionNotice(host: address.label, outcome: outcome)
        let remaining = signedInServers.count
        let client = servers.client(for: address)
        if phase == .signedIn { leaveToSignIn() }
        // Nothing of the account stays on screen: the sign-in under the notice is empty (P2W-17).
        onboarding.email = ""
        deletionCleanup = Task {
            // As after a sign-out (S18): stop this device's pushes with the receipt
            // credential first (a closed Cloud workspace keeps its push rows until it is
            // deleted), then forget the credential and the delivered notifications.
            await client.unregisterPushAfterSignOut()
            await push.didSignOut(of: address, remaining: remaining)
        }
    }

    /// The delete's answer was lost (S15): check whether the session still exists. A
    /// deleted account's session is gone, so the check signs this server out and the
    /// deletion notice shows; a refused delete leaves the screen as it was.
    func checkUnconfirmedDeletion() {
        guard let address = current else { return }
        pendingDeletionCheck = address
        Task { await refreshAll() }
    }
}
