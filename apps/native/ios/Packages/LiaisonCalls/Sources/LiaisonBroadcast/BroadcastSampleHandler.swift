// SPDX-License-Identifier: FSL-1.1-ALv2
#if os(iOS)
@preconcurrency import LiveKit

/// The screen-share broadcast upload extension's handler (ReplayKit). The person starts it
/// from the call screen's Share control (the system broadcast picker) or Control Centre;
/// LiveKit's sample handler sends each screen frame through the App Group's socket to the
/// app, whose call engine publishes it as the call's screen track, and stops when the
/// broadcast stops or the call ends. Nothing is recorded or kept here.
open class BroadcastSampleHandler: LKSampleHandler, @unchecked Sendable {
    /// The broadcast also ends when the app's call screen asks (Stop presenting).
    override public init() {
        super.init()
    }
}
#endif
