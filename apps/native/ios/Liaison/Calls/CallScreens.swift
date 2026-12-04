// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCalls
import SwiftUI

/// The live call's full-screen stage, wired to the controller: actions to the engine and
/// the call's server, video from the engine, the conversation's chat when the call runs on
/// the server the app shows (another server's conversation is not loaded here).
struct CallScreenHost: View {
    let app: AppModel
    @Bindable var calls: CallsController
    @State private var pip = CallPictureInPicture()

    var body: some View {
        if let call = calls.call {
            CallStageView(
                call: call, context: calls.context, stage: calls.stage, flags: flags, actions: actions(call),
                video: CallVideoSource(make: { calls.videoView(identity: $0, screen: $1) },
                                       release: { calls.releaseVideoView($0) }),
                chat: chatOffered(call) ? {
                    AnyView(NavigationStack { ThreadDestination(app: app, threadId: call.threadId, replyRootId: nil) })
                } : nil
            )
            .background { CallPiPAnchor(pip: pip) }
            .onAppear { pip.attach(calls: calls) }
            // PiP follows the speaker, a camera turned on or off, a person who left (CALI-12).
            .onChange(of: CallPictureInPicture.focusKey(calls.stage.layout, participants: call.participants)) {
                pip.refresh()
            }
            .toast($calls.toast)
        }
    }

    private var flags: CallScreenFlags {
        CallScreenFlags(micGranted: calls.micGranted, stopping: calls.stopping, stopFailed: calls.stopFailed,
                        presenting: calls.call?.presenting ?? false, canShare: calls.canShareScreen,
                        inviting: calls.inviting, inviteOutcome: calls.inviteOutcome,
                        guests: calls.guests, withdrawing: calls.withdrawing)
    }

    private func chatOffered(_ call: CallSnapshot) -> Bool { app.current?.origin == call.server }

    private func actions(_ call: CallSnapshot) -> CallScreenActions {
        CallScreenActions(
            onMinimise: { calls.minimise() },
            onMute: { calls.setMuted($0) },
            onCamera: { calls.setCamera($0) },
            onSpeaker: { calls.setSpeaker($0) },
            onShare: { calls.setScreenShare($0) },
            onLeave: { calls.leave() },
            onStopTranscription: { Task { await calls.stopTranscription() } },
            onRing: { ids in Task { await calls.ring(ids) } },
            onInvite: { q, email in Task { await calls.invite(q, emailAfterCall: email) } },
            onLoadGuests: { Task { await calls.loadGuests() } },
            onWithdrawGuest: { id in Task { await calls.withdrawGuest(id) } },
            onOpenSettings: { calls.openSettings() })
    }
}

/// The minimised call: "Call in {thread}", the duration or Reconnecting, the transcription
/// state, Mute, Back to call, Leave. It sits above the tabs on every other screen.
struct CallMiniStrip: View {
    let call: CallSnapshot
    let title: String
    var micGranted = true
    var now: Date?
    var onMute: (Bool) -> Void = { _ in }
    var onBack: () -> Void = {}
    var onLeave: () -> Void = {}

    var body: some View {
        HStack(spacing: 8) {
            Button(action: onBack) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: String(format: String(localized: "calls.ui.miniBarLabel"), title))
                        .font(.subheadline.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 6) {
                        status
                        TranscriptionBadgeView(badge: CallLogic.badge(
                            transcription: call.transcription, recorder: call.recorder, micGranted: micGranted))
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text("calls.ui.backToCall"))
            .accessibilityIdentifier("call.strip.back")
            Button { onMute(call.micEnabled) } label: {
                Image(systemName: call.micEnabled ? "mic.fill" : "mic.slash.fill")
                    .frame(width: 44, height: 44)
                    .background(Circle().fill(call.micEnabled ? CallStageColor.control : Color.white))
                    .foregroundStyle(call.micEnabled ? Color.white : Color.black)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(call.micEnabled ? "calls.ui.mute" : "calls.ui.unmute"))
            .accessibilityIdentifier("call.strip.mute")
            Button(action: onLeave) {
                Image(systemName: "phone.down.fill")
                    .frame(width: 56, height: 44)
                    .background(Capsule().fill(Color(uiColor: .systemRed)))
                    .foregroundStyle(.white)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("calls.ui.leave"))
            .accessibilityIdentifier("call.strip.leave")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(CallStageColor.panel))
        .foregroundStyle(.white)
        .environment(\.colorScheme, .dark)
        .padding(.horizontal, 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.strip")
    }

    @ViewBuilder private var status: some View {
        if let now {
            statusText(now)
        } else {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in statusText(ctx.date) }
        }
    }

    private func statusText(_ date: Date) -> some View {
        Text(verbatim: CallLogic.status(phase: call.phase, reconnecting: call.reconnecting, connectedAt: call.connectedAt, now: date))
            .font(.caption.monospacedDigit())
            .foregroundStyle(.white.opacity(0.75))
            .accessibilityIdentifier("call.strip.status")
    }
}

extension View {
    /// The app-wide call surfaces: the full-screen stage while it shows, the minimised strip
    /// above the content otherwise.
    func callSurfaces(app: AppModel) -> some View {
        modifier(CallSurfaces(app: app))
    }
}

private struct CallSurfaces: ViewModifier {
    let app: AppModel

    func body(content: Content) -> some View {
        if let calls = app.calls {
            content
                .safeAreaInset(edge: .top, spacing: 0) {
                    if calls.minimised, let call = calls.call {
                        CallMiniStrip(
                            call: call, title: calls.context?.title ?? call.title, micGranted: calls.micGranted,
                            onMute: { calls.setMuted($0) }, onBack: { calls.backToCall() }, onLeave: { calls.leave() })
                    }
                }
                // A call that could not start, or ended on a failure, says why here: the
                // call screen is not up then (CALI-5, CALI-9).
                .toast(Binding(get: { calls.screenShown && calls.call != nil ? nil : calls.toast },
                               set: { calls.toast = $0 }))
                .confirmationDialog(
                    Text("native.calls.switchTitle"),
                    isPresented: Binding(get: { calls.pendingSwitch != nil }, set: { if !$0 { calls.cancelSwitch() } }),
                    titleVisibility: .visible, presenting: calls.pendingSwitch
                ) { _ in
                    Button(role: .destructive) { Task { await calls.confirmSwitch() } } label: {
                        Text("native.calls.switchConfirm")
                    }
                    .accessibilityIdentifier("call.switch.confirm")
                    Button(role: .cancel) { calls.cancelSwitch() } label: { Text("calls.ui.cancel") }
                } message: { pending in
                    Text(verbatim: String(format: String(localized: "native.calls.switchBody"), pending.liveTitle))
                }
                .fullScreenCover(isPresented: Binding(
                    get: { calls.screenShown && calls.call != nil }, set: { if !$0 { calls.minimise() } })
                ) {
                    CallScreenHost(app: app, calls: calls)
                }
        } else {
            content
        }
    }
}
