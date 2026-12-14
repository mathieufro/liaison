// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCalls
import SwiftUI
import UIKit

/// What the call screen does: every action goes to the controller, the app or the system.
@MainActor
struct CallScreenActions {
    var onMinimise: () -> Void = {}
    var onMute: (Bool) -> Void = { _ in }
    var onCamera: (Bool) -> Void = { _ in }
    var onSpeaker: (Bool) -> Void = { _ in }
    /// Share this device's screen (true) or stop (false).
    var onShare: (Bool) -> Void = { _ in }
    var onLeave: () -> Void = {}
    var onStopTranscription: () -> Void = {}
    var onRing: ([String]) -> Void = { _ in }
    var onInvite: (String, Bool) -> Void = { _, _ in }
    /// The invite sheet opened: read the call's guest list.
    var onLoadGuests: () -> Void = {}
    var onWithdrawGuest: (String) -> Void = { _ in }
    var onOpenSettings: () -> Void = {}
}

/// Where tiles get their video (the engine's LiveKit views); nil draws avatars only.
@MainActor
struct CallVideoSource {
    var make: (_ identity: String, _ screen: Bool) -> UIView?
    var release: (UIView) -> Void
}

/// What the call screen shows besides the engine's snapshot.
struct CallScreenFlags: Equatable {
    var micGranted = true
    var stopping = false
    var stopFailed = false
    /// This device shares its screen (the presenting bar).
    var presenting = false
    /// This phone can present its screen (the broadcast extension is in the app): Share
    /// sits in the control bar; otherwise More says where sharing works.
    var canShare = false
    var inviting = false
    var inviteOutcome: InviteOutcome?
    /// The call's guests (the invite sheet's list) and those being withdrawn.
    var guests: [CallGuest] = []
    var withdrawing: Set<String> = []
}

/// The stage's own dark surface, whatever the app's appearance (the call view is a dark stage).
enum CallStageColor {
    static let background = Color(red: 0x0E / 255, green: 0x10 / 255, blue: 0x14 / 255)
    static let tile = Color(red: 0x22 / 255, green: 0x25 / 255, blue: 0x2C / 255)
    static let control = Color(red: 0x33 / 255, green: 0x37 / 255, blue: 0x40 / 255)
    static let panel = Color(red: 0x18 / 255, green: 0x1A / 255, blue: 0x20 / 255)
}

/// THE IN-CALL SCREEN (ui:call-screen), the immersive call view: a full-screen dark stage
/// with the participants in a grid sized to the screen (or a big stage and a filmstrip for
/// a pin, a screen share or the speaker), this device's self-view, the speaking highlight,
/// the "You are presenting" bar, and one bottom-centred control bar (mic, camera, share,
/// more, Leave). People and the conversation's chat open in a sheet on iPhone and in a side
/// panel on iPad. The controls hide after a few seconds without a touch and come back on a
/// tap; the transcription state and the microphone warning never hide.
struct CallStageView: View {
    let call: CallSnapshot
    let context: CallContext?
    @Bindable var stage: CallStageModel
    var flags = CallScreenFlags()
    var actions = CallScreenActions()
    var video: CallVideoSource?
    /// The clock of the status line (tests pin it); nil: the real one, ticking.
    var now: Date?
    /// Ticks the speaking debounce and hides the controls (off in snapshots).
    var live = true
    /// The conversation's chat (nil: not offered, e.g. the call runs on another server).
    var chat: (() -> AnyView)?

    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    var body: some View {
        GeometryReader { geo in
            let wide = geo.size.width >= 700
            HStack(spacing: 0) {
                mainColumn(wide: wide)
                if wide, let panel = stage.panel {
                    panelContent(panel)
                        .frame(width: 360)
                        .background(CallStageColor.panel)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("call.panel")
                }
            }
            .sheet(isPresented: phoneSheetBinding(wide: wide)) {
                if let panel = stage.panel {
                    panelContent(panel)
                        .presentationDetents([.medium, .large])
                        .presentationBackground(CallStageColor.panel)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("call.panel")
                }
            }
        }
        .background(CallStageColor.background.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
        .foregroundStyle(.white)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.screen")
        .sheet(isPresented: $stage.moreOpen) { moreSheet }
        .sheet(isPresented: $stage.ringOpen) {
            RingPickerSheet(people: CallLogic.ringable(context?.ringable ?? [], inCall: call.participants)) { ids in
                stage.ringOpen = false
                actions.onRing(ids)
            }
            .environment(\.colorScheme, .dark)
        }
        .sheet(isPresented: $stage.inviteOpen) {
            InviteGuestSheet(inviting: flags.inviting, outcome: flags.inviteOutcome, guests: flags.guests,
                             withdrawing: flags.withdrawing, onInvite: actions.onInvite,
                             onWithdraw: actions.onWithdrawGuest)
                .environment(\.colorScheme, .dark)
                .onAppear(perform: actions.onLoadGuests)
        }
        .task(id: live) {
            guard live else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                stage.tick(now: Date().timeIntervalSince1970)
            }
        }
        .task(id: HideKey(touches: stage.touches, visible: stage.controlsVisible, sheet: stage.sheetOpen)) {
            guard live, stage.controlsVisible, !stage.sheetOpen else { return }
            try? await Task.sleep(for: .seconds(CallStageLayout.controlsHide))
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.2)) { stage.hideControls(voiceOver: voiceOver) } }
        }
    }

    private struct HideKey: Hashable {
        let touches: Int
        let visible: Bool
        let sheet: Bool
    }

    private func phoneSheetBinding(wide: Bool) -> Binding<Bool> {
        Binding(get: { !wide && stage.panel != nil }, set: { if !$0 { stage.panel = nil } })
    }

    // ---- the main column ---------------------------------------------------------------

    private func mainColumn(wide: Bool) -> some View {
        VStack(spacing: 0) {
            if stage.controlsVisible {
                topBar.transition(.opacity)
            }
            if flags.presenting { presentingBar }
            if !flags.micGranted { micWarning }
            ZStack(alignment: .topLeading) {
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { withAnimation(.easeOut(duration: 0.2)) { stage.tapStage() } }
                    .accessibilityHidden(true)
                StageArea(stage: stage, layout: stage.layout, video: video, group: context?.group == true, onPin: { key in
                    withAnimation(.easeOut(duration: 0.2)) { stage.pin(key) }
                }, onStage: { _ in
                    withAnimation(.easeOut(duration: 0.2)) { stage.tapStage() }
                })
                // Tiles have the screen's size, not the text's: their chips stop growing at AX1.
                .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                // The transcription consent state never hides with the controls.
                TranscriptionBadgeView(badge: badge)
                    .padding(6)
            }
            .padding(8)
            if stage.controlsVisible {
                controlBar.transition(.opacity)
            }
        }
    }

    private var badge: TranscriptionBadge {
        CallLogic.badge(transcription: call.transcription, recorder: call.recorder, micGranted: flags.micGranted)
    }

    private var title: String {
        let t = context?.title ?? call.title
        return t.isEmpty ? String(localized: "calls.ui.panelLabel") : t
    }

    /// Minimise, the conversation's name and the status line, People and Chat.
    private var topBar: some View {
        HStack(spacing: 4) {
            StageIconButton(symbol: "chevron.down", label: "native.calls.minimise", id: "call.minimise") {
                actions.onMinimise()
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: title)
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("call.title")
                statusLine
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            StageIconButton(symbol: "person.2", label: "native.calls.people", id: "call.people",
                            selected: stage.panel == .people) {
                stage.touched()
                stage.togglePanel(.people)
            }
            if chat != nil {
                StageIconButton(symbol: "bubble.left.and.bubble.right", label: "native.calls.chat", id: "call.chat",
                                selected: stage.panel == .chat) {
                    stage.touched()
                    stage.togglePanel(.chat)
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.topBar")
    }

    @ViewBuilder private var statusLine: some View {
        if let now {
            statusText(now)
        } else {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in statusText(ctx.date) }
        }
    }

    private func statusText(_ date: Date) -> some View {
        Text(verbatim: CallLogic.status(phase: call.phase, reconnecting: call.reconnecting, connectedAt: call.connectedAt, now: date))
            .font(.subheadline.monospacedDigit())
            .foregroundStyle(.white.opacity(0.7))
            .accessibilityIdentifier("call.status")
    }

    /// "You are presenting" with Stop, above the stage while this device shares its screen.
    /// Side by side when it fits, else the words above the button (large text).
    private var presentingBar: some View {
        let words = HStack(spacing: 8) {
            Image(systemName: "rectangle.inset.filled.on.rectangle").accessibilityHidden(true)
            Text("native.calls.youArePresenting")
                .font(.subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
        }
        let stop = Button { actions.onShare(false) } label: {
            Text("native.calls.stopPresenting").font(.subheadline.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(Capsule().fill(.white.opacity(0.18)))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("call.stopPresenting")
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                words.fixedSize()
                Spacer(minLength: 0)
                stop.fixedSize()
            }
            VStack(alignment: .leading, spacing: 6) {
                words
                stop
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(LiaisonColor.accent.opacity(0.55)))
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.presenting")
    }

    /// The microphone is refused: the others cannot hear this person; the way to Settings.
    private var micWarning: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("native.calls.micOff")
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            Button(action: actions.onOpenSettings) {
                Text("native.you.openSystemSettings").font(.subheadline.weight(.semibold)).frame(minHeight: 44)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 12)
            .background(Capsule().fill(.white.opacity(0.18)))
            .accessibilityIdentifier("call.micSettings")
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(CallStageColor.tile))
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.micOff")
    }

    /// Mic, camera, share, more, and the red Leave, centred at the bottom (the web's order).
    /// A build without the broadcast extension has no Share here (More says where it works).
    private var controlBar: some View {
        HStack(spacing: 10) {
            RoundControl(symbol: call.micEnabled ? "mic.fill" : "mic.slash.fill",
                         label: call.micEnabled ? LocalizedStringKey("calls.ui.mute") : LocalizedStringKey("calls.ui.unmute"),
                         toggled: !call.micEnabled, id: "call.mute") {
                stage.touched()
                actions.onMute(call.micEnabled)
            }
            RoundControl(symbol: call.cameraEnabled ? "video.fill" : "video.slash.fill",
                         label: call.cameraEnabled ? LocalizedStringKey("calls.ui.cameraOff") : LocalizedStringKey("calls.ui.cameraOn"),
                         toggled: !call.cameraEnabled, id: "call.camera") {
                stage.touched()
                actions.onCamera(!call.cameraEnabled)
            }
            if flags.canShare {
                RoundControl(symbol: flags.presenting ? "rectangle.on.rectangle.slash" : "rectangle.on.rectangle",
                             label: flags.presenting ? LocalizedStringKey("native.calls.stopPresenting")
                                 : LocalizedStringKey("calls.ui.shareScreen"),
                             toggled: flags.presenting, id: "call.share") {
                    stage.touched()
                    actions.onShare(!flags.presenting)
                }
            }
            RoundControl(symbol: "ellipsis", label: "calls.ui.moreCallOptions", toggled: false, id: "call.more") {
                stage.touched()
                stage.moreOpen = true
            }
            Button(action: actions.onLeave) {
                Image(systemName: "phone.down.fill")
                    .font(.title3.weight(.semibold))
                    .frame(width: 72, height: 56)
                    .background(Capsule().fill(Color(uiColor: .systemRed)))
                    .foregroundStyle(.white)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("calls.ui.leave"))
            .accessibilityIdentifier("call.leave")
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
        // Round buttons of a fixed size: the symbols stop growing; the Large Content Viewer
        // shows each one's name on a long press.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.controls")
    }

    // ---- More, people, chat -------------------------------------------------------------

    /// More: layout, speaker, transcription, Ring…, invite a guest, the system settings.
    private var moreSheet: some View {
        NavigationStack {
            List {
                Section {
                    Picker(selection: $stage.preference) {
                        Text("native.calls.layoutAuto").tag(StagePreference.auto)
                        Text("native.calls.layoutTiled").tag(StagePreference.tiled)
                        Text("native.calls.layoutSpotlight").tag(StagePreference.spotlight)
                    } label: {
                        Text("native.calls.layout")
                    }
                    .accessibilityIdentifier("call.more.layout")
                    Button { actions.onSpeaker(!call.speaker) } label: {
                        Label(call.speaker ? LocalizedStringKey("native.calls.speakerOff") : LocalizedStringKey("native.calls.speakerOn"),
                              systemImage: call.speaker ? "speaker.wave.2.fill" : "speaker.wave.2")
                    }
                    .accessibilityIdentifier("call.more.speaker")
                }
                Section {
                    TranscriptionBadgeView(badge: badge)
                        .listRowBackground(Color.clear)
                    // After a refused switch-off this phone already stopped: the switch stays to retry.
                    if call.transcription || flags.stopFailed {
                        Toggle(isOn: Binding(get: { true }, set: { on in if !on { actions.onStopTranscription() } })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("calls.ui.transcriptionSwitch")
                                Text("calls.ui.transcriptionSwitchHelp")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .disabled(flags.stopping)
                        .accessibilityIdentifier("call.more.transcription")
                    }
                    if flags.stopFailed {
                        Text("native.calls.transcriptionOffFailedHere")
                            .font(.subheadline)
                            .foregroundStyle(Color(uiColor: .systemRed))
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("call.more.transcriptionFailed")
                    }
                }
                Section {
                    if context?.group == true {
                        Button {
                            stage.moreOpen = false
                            stage.ringOpen = true
                        } label: { Label("calls.ui.ringMenu", systemImage: "phone.arrow.up.right") }
                            .accessibilityIdentifier("call.more.ring")
                    }
                    Button {
                        stage.moreOpen = false
                        stage.inviteOpen = true
                    } label: { Label("calls.guest.invite", systemImage: "person.badge.plus") }
                        .accessibilityIdentifier("call.more.invite")
                    Button(action: actions.onOpenSettings) {
                        Label("native.you.openSystemSettings", systemImage: "gear")
                    }
                    .accessibilityIdentifier("call.more.settings")
                }
                if !flags.canShare {
                    Section {
                        // No broadcast extension in this build: unavailable here, and says where it works.
                        Label("calls.ui.shareScreen", systemImage: "rectangle.on.rectangle")
                            .foregroundStyle(.secondary)
                            .accessibilityElement(children: .combine)
                            .accessibilityAddTraits(.isStaticText)
                            .accessibilityHint(Text("calls.ui.shareFromWebApp"))
                            .accessibilityIdentifier("call.more.share")
                    } footer: {
                        Text("calls.ui.shareFromWebApp")
                    }
                }
            }
            .navigationTitle(Text("calls.ui.moreCallOptions"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button { stage.moreOpen = false } label: { Text("kernel.close") }
                        .accessibilityIdentifier("call.more.close")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .environment(\.colorScheme, .dark)
        .accessibilityIdentifier("call.more")
    }

    /// People in the call, or the conversation's chat, with tabs when both are offered.
    private func panelContent(_ panel: CallPanel) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                PanelTab(title: "native.calls.people", selected: panel == .people, id: "call.panel.people") {
                    stage.panel = .people
                }
                if chat != nil {
                    PanelTab(title: "native.calls.chat", selected: panel == .chat, id: "call.panel.chat") {
                        stage.panel = .chat
                    }
                }
                Spacer(minLength: 0)
                StageIconButton(symbol: "xmark", label: "kernel.close", id: "call.panel.close") { stage.panel = nil }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            switch panel {
            case .people:
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(call.participants) { p in PersonRow(person: p) }
                    }
                }
            case .chat:
                if let chat { chat() } else { Spacer() }
            }
        }
    }
}

// ---- the stage ------------------------------------------------------------------------

/// The grid, or the big stage and its filmstrip, the self-view, or the waiting card.
private struct StageArea: View {
    let stage: CallStageModel
    let layout: StageLayout
    let video: CallVideoSource?
    /// Ring… is offered (a group conversation).
    let group: Bool
    let onPin: (String) -> Void
    let onStage: (String) -> Void

    private static let gap: CGFloat = 8
    /// Filmstrip tiles: 144 x 112 in the side strip (landscape), 88 x 112 portrait tiles in
    /// the bottom strip (four fit across a phone).
    private static let filmH: CGFloat = 112
    private func filmW(vertical: Bool) -> CGFloat { vertical ? 144 : 88 }

    private func person(_ id: String) -> CallParticipant? { stage.participants.first { $0.identity == id } }

    var body: some View {
        GeometryReader { geo in
            if let main = layout.stage {
                staged(main, size: geo.size)
            } else if layout.alone {
                alone(size: geo.size)
            } else {
                grid(size: geo.size)
            }
        }
    }

    // ---- grid --------------------------------------------------------------------------

    private func grid(size: CGSize) -> some View {
        let gap = Self.gap
        let cells = layout.grid.count + (layout.gridOverflow > 0 ? 1 : 0)
        let dims = CallStageLayout.gridDims(count: cells, width: size.width, height: size.height, gap: gap)
        let cols = max(dims.cols, 1)
        let indices = Array(0..<cells)
        let rows = stride(from: 0, to: cells, by: cols).map { Array(indices[$0..<min($0 + cols, cells)]) }
        let pinnable = layout.grid.count >= 2
        // The one tile of a two-person call, centred: the self-view floats inside it.
        let soleTile = CGRect(x: ((size.width - dims.tileW) / 2).rounded(), y: ((size.height - dims.tileH) / 2).rounded(),
                              width: dims.tileW, height: dims.tileH)
        return ZStack(alignment: .topLeading) {
            VStack(spacing: gap) {
                ForEach(rows.indices, id: \.self) { r in
                    HStack(spacing: gap) {
                        ForEach(rows[r], id: \.self) { i in
                            if i < layout.grid.count {
                                let item = layout.grid[i]
                                if let p = person(item.identity) {
                                    StageTile(item: item, person: p, speaking: stage.isSpeaking(p.identity), size: .grid,
                                              pinned: stage.pinned == item.key, pinnable: pinnable,
                                              onTap: pinnable ? onPin : onStage, video: video)
                                        .frame(width: dims.tileW, height: dims.tileH)
                                }
                            } else {
                                OverflowTile(count: layout.gridOverflow) { stage.panel = .people }
                                    .frame(width: dims.tileW, height: dims.tileH)
                            }
                        }
                    }
                }
            }
            .frame(width: size.width, height: size.height)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("call.stage.grid")
            if let selfItem = layout.selfView, let p = person(selfItem.identity) {
                let frame = CallStageLayout.selfViewFrame(in: soleTile)
                StageTile(item: selfItem, person: p, speaking: stage.isSpeaking(p.identity), size: .selfView,
                          pinned: false, pinnable: false, onTap: onStage, video: video)
                    .frame(width: frame.width, height: frame.height)
                    .shadow(radius: 6)
                    .offset(x: frame.minX, y: frame.minY)
                    .accessibilityIdentifier("call.selfView")
            }
        }
    }

    // ---- alone -------------------------------------------------------------------------

    /// Nobody else yet: a calm card in the middle (who is here, Ring… and Invite a guest)
    /// above this device's own tile at grid size.
    private func alone(size: CGSize) -> some View {
        let me = layout.grid.first.flatMap { item in person(item.identity).map { (item, $0) } }
        let tile = CallStageLayout.clamp(width: size.width * 0.6, height: size.height * 0.4,
                                         to: CallStageLayout.aspectRange(width: size.width, height: size.height))
        return VStack(spacing: 16) {
            Spacer(minLength: 0)
            VStack(spacing: 8) {
                Text("native.calls.alone")
                    .font(.title3.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text("calls.guest.waiting")
                    .font(.subheadline)
                    .foregroundStyle(.white.opacity(0.75))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    if group {
                        AloneAction(title: "calls.ui.ringMenu", symbol: "phone.arrow.up.right", id: "call.alone.ring") {
                            stage.ringOpen = true
                        }
                    }
                    AloneAction(title: "calls.guest.invite", symbol: "person.badge.plus", id: "call.alone.invite") {
                        stage.inviteOpen = true
                    }
                }
                .padding(.top, 4)
            }
            .padding(16)
            .frame(maxWidth: 420)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(CallStageColor.tile))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("call.alone")
            if let me {
                StageTile(item: me.0, person: me.1, speaking: false, size: .grid, pinned: false, pinnable: false,
                          onTap: onStage, video: video)
                    .frame(width: tile.width, height: tile.height)
            }
            Spacer(minLength: 0)
        }
        .frame(width: size.width, height: size.height)
    }

    // ---- stage and filmstrip -----------------------------------------------------------

    @ViewBuilder
    private func staged(_ main: StageItem, size: CGSize) -> some View {
        let landscape = size.width > size.height
        let mainTile = GeometryReader { box in
            if let p = person(main.identity) {
                // A screen fits its box (it is fitted inside, never cropped); a person's
                // tile takes the box's largest clamped shape, cropped to fill (no bands).
                let frame = main.screen ? CGRect(origin: .zero, size: box.size)
                    : CallStageLayout.stageFrame(width: box.size.width, height: box.size.height)
                StageTile(item: main, person: p, speaking: stage.isSpeaking(p.identity), size: .stage,
                          pinned: stage.pinned == main.key, pinnable: true, onTap: onPin, video: video)
                    .frame(width: frame.width, height: frame.height)
                    .offset(x: frame.minX, y: frame.minY)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.stage.main")
        if landscape {
            HStack(spacing: Self.gap) {
                mainTile.frame(maxWidth: .infinity, maxHeight: .infinity)
                if !layout.filmstrip.isEmpty {
                    filmstrip(capacity: CallStageLayout.filmCapacity(length: size.height, tile: Self.filmH, gap: Self.gap),
                              vertical: true)
                        .frame(width: filmW(vertical: true))
                }
            }
        } else {
            VStack(spacing: Self.gap) {
                mainTile.frame(maxWidth: .infinity, maxHeight: .infinity)
                if !layout.filmstrip.isEmpty {
                    filmstrip(capacity: CallStageLayout.filmCapacity(length: size.width, tile: filmW(vertical: false),
                                                                     gap: Self.gap),
                              vertical: false)
                        .frame(height: Self.filmH)
                }
            }
        }
    }

    /// The tiles that fit, whole, and a "+N" for the rest (it opens People).
    @ViewBuilder
    private func filmstrip(capacity: Int, vertical: Bool) -> some View {
        let (shown, overflow) = CallStageLayout.filmItems(layout.filmstrip, capacity: capacity)
        let items = Group {
            ForEach(shown, id: \.key) { item in
                if let p = person(item.identity) {
                    StageTile(item: item, person: p, speaking: stage.isSpeaking(p.identity), size: .film,
                              pinned: stage.pinned == item.key, pinnable: true, onTap: onPin, video: video)
                        .frame(width: filmW(vertical: vertical), height: Self.filmH)
                }
            }
            if overflow > 0 {
                OverflowTile(count: overflow) { stage.panel = .people }
                    .frame(width: filmW(vertical: vertical), height: Self.filmH)
            }
        }
        Group {
            if vertical {
                VStack(spacing: Self.gap) { items }
            } else {
                HStack(spacing: Self.gap) { items }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.filmstrip")
    }
}

/// "+N": the people past the grid's or the filmstrip's room; a tap opens People.
private struct OverflowTile: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous).fill(CallStageColor.control)
                Text(verbatim: String(format: String(localized: "native.calls.moreCount"), "\(count)"))
                    .font(.title3.weight(.semibold))
                    .monospacedDigit()
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: String(format: String(localized: "native.calls.morePeople"), "\(count)")))
        .accessibilityIdentifier("call.overflow")
    }
}

/// A button of the waiting card.
private struct AloneAction: View {
    let title: LocalizedStringKey
    let symbol: String
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Capsule().fill(.white.opacity(0.18)))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

enum TileSize { case grid, stage, film, selfView }

/// One item of the stage: a person (camera video when on, else the avatar) or a shared
/// screen. The speaking person's tile has an outline; the name chip says who, muted, a weak
/// link and a guest. A tap pins the item to the stage (or unpins it).
private struct StageTile: View {
    let item: StageItem
    let person: CallParticipant
    let speaking: Bool
    let size: TileSize
    let pinned: Bool
    /// The tile can be pinned (a tap pins it); otherwise a tap is a tap on the stage.
    let pinnable: Bool
    let onTap: (String) -> Void
    let video: CallVideoSource?

    private var name: String { CallLogic.tileName(person) }
    private var label: String {
        item.screen ? String(format: String(localized: "calls.ui.screenOf"), name) : name
    }
    private var small: Bool { size == .film || size == .selfView }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: small ? 10 : 14, style: .continuous)
        ZStack {
            shape.fill(CallStageColor.tile)
            content
            VStack {
                HStack {
                    Spacer()
                    if pinned {
                        Image(systemName: "pin.fill")
                            .font(.caption)
                            .padding(8)
                            .accessibilityLabel(Text("native.calls.pin"))
                    }
                }
                Spacer()
                HStack {
                    // This device's own screen already says "You are presenting".
                    if !(item.screen && person.isLocal) { nameChip }
                    Spacer(minLength: 0)
                }
                .padding(6)
            }
        }
        .clipShape(shape)
        .overlay {
            if speaking && !item.screen {
                shape.strokeBorder(LiaisonColor.accent, lineWidth: 3)
            } else if pinned {
                shape.strokeBorder(.white.opacity(0.5), lineWidth: 2)
            }
        }
        .contentShape(shape)
        .onTapGesture { onTap(item.key) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: accessibilityText))
        .accessibilityAddTraits(pinnable ? .isButton : [])
        .accessibilityHint(pinnable ? Text(pinned ? "native.calls.unpin" : "native.calls.pin") : Text(verbatim: ""))
        .accessibilityIdentifier(item.screen ? "call.screenTile.\(person.identity)" : "call.tile.\(person.identity)")
    }

    private var accessibilityText: String {
        var parts = [label]
        if !item.screen {
            if speaking { parts.append(String(localized: "native.calls.speaking")) }
            if !person.micEnabled { parts.append(String(localized: "native.calls.muted")) }
            if person.isGuest { parts.append(String(localized: "calls.ui.guestBadge")) }
            if person.quality == .poor || person.quality == .lost { parts.append(CallLogic.qualityLabel(person.quality)) }
        }
        return parts.joined(separator: ", ")
    }

    @ViewBuilder private var content: some View {
        if item.screen && person.isLocal {
            // Never this device's own screen (a mirror of a mirror): a calm card.
            VStack(spacing: 6) {
                Image(systemName: "rectangle.inset.filled.on.rectangle").font(.title)
                Text("native.calls.youArePresenting").font(.subheadline).multilineTextAlignment(.center)
            }
            .padding(12)
        } else if item.screen {
            if let video, let key = CallLogic.videoKey(person, screen: true) {
                CallVideoView(identity: person.identity, screen: true, source: video).id(key)
            } else {
                // Not subscribed yet: the screen's sign on the dark tile, never a blank.
                Image(systemName: "rectangle.inset.filled.on.rectangle").font(.largeTitle).accessibilityHidden(true)
            }
        } else if let video, let key = CallLogic.videoKey(person, screen: false) {
            // A new view per track (CALI-2): a late subscription or a replaced track gets one;
            // until there is a track to draw, the avatar shows.
            CallVideoView(identity: person.identity, screen: false, source: video).id(key)
        } else {
            Avatar(name: CallLogic.avatarName(person), seed: person.identity, baseSize: size == .stage ? 96 : size == .grid ? 64 : 40)
                .accessibilityHidden(true)
        }
    }

    private var nameChip: some View {
        HStack(spacing: 4) {
            if !item.screen && speaking {
                Image(systemName: "waveform").font(.caption2).accessibilityHidden(true)
            }
            if !item.screen && !person.micEnabled {
                Image(systemName: "mic.slash.fill").font(.caption2).accessibilityHidden(true)
            }
            Text(verbatim: label)
                .font(small ? .caption2 : .caption)
                .lineLimit(2)
            if !item.screen && person.isGuest && !small {
                Text("calls.ui.guestBadge").font(.caption2).foregroundStyle(.white.opacity(0.8))
            }
            if !item.screen && (person.quality == .poor || person.quality == .lost) {
                Image(systemName: "wifi.exclamationmark").font(.caption2).accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.black.opacity(0.55)))
        .foregroundStyle(.white)
    }
}

/// A LiveKit video view from the engine, released when its tile goes.
struct CallVideoView: UIViewRepresentable {
    let identity: String
    let screen: Bool
    let source: CallVideoSource

    final class Coordinator {
        var view: UIView?
        var release: ((UIView) -> Void)?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        container.backgroundColor = .clear
        if let view = source.make(identity, screen) {
            view.frame = container.bounds
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            container.addSubview(view)
            context.coordinator.view = view
            context.coordinator.release = source.release
        }
        return container
    }

    /// A container still empty (the track was not there yet) asks again.
    func updateUIView(_ uiView: UIView, context: Context) {
        guard context.coordinator.view == nil, let view = source.make(identity, screen) else { return }
        view.frame = uiView.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        uiView.addSubview(view)
        context.coordinator.view = view
        context.coordinator.release = source.release
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        if let view = coordinator.view { coordinator.release?(view) }
        uiView.subviews.forEach { $0.removeFromSuperview() }
    }
}

// ---- small pieces ---------------------------------------------------------------------

/// The transcription consent state, always visible while in the call.
struct TranscriptionBadgeView: View {
    let badge: TranscriptionBadge

    var body: some View {
        HStack(spacing: 6) {
            if badge == .on { Image(systemName: "waveform").font(.caption).accessibilityHidden(true) }
            Text(verbatim: CallLogic.badgeText(badge))
                .font(.caption.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .fill(badge == .on ? LiaisonColor.accent.opacity(0.6) : Color.white.opacity(0.14)))
        .foregroundStyle(.white)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("call.badge")
    }
}

private struct RoundControl: View {
    let symbol: String
    let label: LocalizedStringKey
    let toggled: Bool
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.title3.weight(.semibold))
                .frame(width: 56, height: 56)
                .background(Circle().fill(toggled ? Color.white : CallStageColor.control))
                .foregroundStyle(toggled ? Color.black : Color.white)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
        .accessibilityShowsLargeContentViewer { Label(label, systemImage: symbol) }
        .accessibilityIdentifier(id)
    }
}

private struct StageIconButton: View {
    let symbol: String
    let label: LocalizedStringKey
    let id: String
    var selected = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .frame(width: 44, height: 44)
                .background(Circle().fill(selected ? Color.white.opacity(0.22) : Color.clear))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(label))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
    }
}

private struct PanelTab: View {
    let title: LocalizedStringKey
    let selected: Bool
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title).font(.subheadline.weight(.semibold))
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Capsule().fill(selected ? Color.white.opacity(0.22) : Color.clear))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
    }
}

private struct PersonRow: View {
    let person: CallParticipant

    var body: some View {
        let name = CallLogic.tileName(person)
        HStack(spacing: 12) {
            Avatar(name: CallLogic.avatarName(person), seed: person.identity, baseSize: 36).accessibilityHidden(true)
            Text(verbatim: name).font(.body).frame(maxWidth: .infinity, alignment: .leading)
            if person.sharing {
                Image(systemName: "rectangle.inset.filled.on.rectangle")
                    .accessibilityLabel(Text(verbatim: String(format: String(localized: "calls.ui.screenOf"), name)))
            }
            if !person.micEnabled {
                Image(systemName: "mic.slash.fill").accessibilityLabel(Text("native.calls.muted"))
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .frame(minHeight: 56)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("call.person.\(person.identity)")
    }
}

/// Ring…: the conversation's people not in the call, picked and rung.
struct RingPickerSheet: View {
    let people: [ChatParticipant]
    let onRing: ([String]) -> Void
    @State private var picked: Set<String> = []
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    private var shown: [ChatParticipant] {
        let q = query.trimmingCharacters(in: .whitespaces)
        return q.isEmpty ? people : people.filter { $0.name.localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        NavigationStack {
            List {
                if shown.isEmpty {
                    Text("calls.ui.ringPickerEmpty").foregroundStyle(.secondary)
                }
                ForEach(shown) { p in
                    Button {
                        if picked.contains(p.id) { picked.remove(p.id) } else { picked.insert(p.id) }
                    } label: {
                        HStack(spacing: 12) {
                            Avatar(name: p.name, seed: p.id, baseSize: 32).accessibilityHidden(true)
                            Text(verbatim: p.name).frame(maxWidth: .infinity, alignment: .leading)
                            if picked.contains(p.id) { Image(systemName: "checkmark").accessibilityHidden(true) }
                        }
                    }
                    .accessibilityAddTraits(picked.contains(p.id) ? .isSelected : [])
                    .accessibilityIdentifier("call.ring.\(p.id)")
                }
            }
            .searchable(text: $query, prompt: Text("calls.ui.ringPickerFilter"))
            .navigationTitle(Text("calls.ui.ringPickerTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Text("kernel.close") }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button { onRing(Array(picked)) } label: { Text("calls.ui.ringSend") }
                        .disabled(picked.isEmpty)
                        .accessibilityIdentifier("call.ring.send")
                }
            }
        }
        .accessibilityIdentifier("call.ringPicker")
    }
}

/// Invite a guest (ui:call-guests): a name or an address, what the server answered, and the
/// call's guests with Withdraw. The join link is minted and mailed by the server only.
struct InviteGuestSheet: View {
    let inviting: Bool
    let outcome: InviteOutcome?
    var guests: [CallGuest] = []
    var withdrawing: Set<String> = []
    let onInvite: (String, Bool) -> Void
    var onWithdraw: (String) -> Void = { _ in }
    @State private var query = ""
    @State private var emailAfterCall = false
    @Environment(\.dismiss) private var dismiss

    private func send() {
        onInvite(query, emailAfterCall)
        emailAfterCall = false
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField(text: $query, prompt: Text("calls.guest.invitePlaceholder")) { Text("calls.guest.invitePlaceholder") }
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .onSubmit { send() }
                    .accessibilityIdentifier("call.invite.field")
                Toggle(isOn: $emailAfterCall) { Text("calls.guest.emailAfterCall") }
                    .accessibilityIdentifier("call.invite.emailAfterCall")
                if let outcome {
                    Text(verbatim: outcome.text).accessibilityIdentifier("call.invite.outcome")
                }
                if !guests.isEmpty {
                    Section {
                        ForEach(guests) { guest in
                            GuestRow(guest: guest, withdrawing: withdrawing.contains(guest.id)) { onWithdraw(guest.id) }
                        }
                    } header: {
                        Text("calls.guest.guestsTitle").accessibilityIdentifier("call.guests")
                    }
                }
            }
            .navigationTitle(Text("calls.guest.invite"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Text("kernel.close") }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button { send() } label: { Text("calls.guest.inviteSend") }
                        .disabled(inviting || query.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityIdentifier("call.invite.send")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// One guest: who, where they are (invited, in the call, left, withdrawn) and Withdraw.
private struct GuestRow: View {
    let guest: CallGuest
    let withdrawing: Bool
    let onWithdraw: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: guest.label)
                Text(verbatim: guest.stateText).font(.footnote).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 8)
            if guest.state != .withdrawn {
                Button(role: .destructive, action: onWithdraw) { Text("calls.guest.withdraw") }
                    .buttonStyle(.borderless)
                    .disabled(withdrawing)
                    .accessibilityIdentifier("call.guest.\(guest.id).withdraw")
            }
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.guest.\(guest.id)")
    }
}
