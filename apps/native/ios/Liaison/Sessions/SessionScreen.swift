// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// One session (charter tab:kernel:session): the header chips, the transcript live as
/// events arrive, the waiting request cards answered by the user's own tap, Stop after a
/// confirm and Mark done. No steering composer, no model or level switches (P3).
struct SessionScreen: View {
    let app: AppModel
    let sessionId: String
    @State private var model: SessionModel?
    @State private var assist: ComposerAssist?

    var body: some View {
        Group {
            if let model {
                SessionContent(model: model, assist: assist)
                    .task {
                        guard assist == nil else { return }
                        assist = app.makeAssist(getText: { model.draft }, setText: { model.draft = $0 })
                        await assist?.load()
                    }
            } else {
                ProgressView()
            }
        }
        .task {
            if model == nil { model = app.makeSessionModel(id: sessionId) }
        }
    }
}

private struct SessionContent: View {
    @Bindable var model: SessionModel
    let assist: ComposerAssist?
    @Environment(\.scenePhase) private var scenePhase
    @State private var confirmStop = false
    @State private var showDetails = false
    @State private var atBottom = false
    @State private var focusRequest: String?
    @State private var ringed: String?

    var body: some View {
        content
            .navigationTitle(Text(verbatim: model.session?.title ?? String(localized: "kernel.nodeSessions.view.title")))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .alert("native.sessions.stopTitle", isPresented: $confirmStop) {
                Button("kernel.bugReport.cancel", role: .cancel) {}
                Button("native.sessions.stop", role: .destructive) { Task { await model.stop() } }
                    .accessibilityIdentifier("session-stop-confirm")
            } message: {
                Text("native.sessions.stopBody")
            }
            .sheet(isPresented: $showDetails) {
                if let s = model.session { SessionDetailsSheet(session: s) }
            }
            .task {
                model.listen()
                if model.session == nil { await model.open() }
                focusRequest = model.transcript.oldestPending?.requestId
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if model.canSteer { SessionComposerBar(model: model, assist: assist) }
            }
            .onDisappear {
                model.stopListening()
                assist?.leave()
            }
            .onChange(of: scenePhase) { _, phase in
                // Backgrounded or locked: a take is dropped and the mic released.
                if phase != .active { assist?.leave() }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("session-screen")
    }

    @ViewBuilder
    private var content: some View {
        if model.loading && model.session == nil {
            VStack(spacing: 12) {
                ProgressView()
                Text("kernel.nodeSessions.view.loading").foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityIdentifier("session-loading")
        } else if model.failed && model.session == nil {
            ErrorState(title: "kernel.nodeSessions.view.error", id: "session-error") { Task { await model.open() } }
        } else {
            transcript
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if model.canStop {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    confirmStop = true
                } label: {
                    Label("kernel.nodeSessions.phone.stop", systemImage: "stop.circle")
                }
                .tint(.red)
                .disabled(model.stopping)
                .accessibilityIdentifier("session-stop")
            }
        }
        if model.session != nil {
            ToolbarItem(placement: .secondaryAction) {
                Menu {
                    if model.session?.ended == false || model.session?.status == "waiting" {
                        Button {
                            Task { await model.markDone() }
                        } label: {
                            Label("kernel.nodeSessions.header.markDone", systemImage: "checkmark.circle")
                        }
                        .disabled(model.markingDone)
                        .accessibilityIdentifier("session-mark-done")
                    }
                    Button {
                        showDetails = true
                    } label: {
                        Label("kernel.nodeSessions.phone.details", systemImage: "info.circle")
                    }
                } label: {
                    Label("kernel.nodeSessions.phone.more", systemImage: "ellipsis.circle")
                }
                .accessibilityIdentifier("session-actions")
            }
        }
    }

    // ---- header ------------------------------------------------------------------------

    @ViewBuilder
    private var header: some View {
        if let s = model.session {
            VStack(alignment: .leading, spacing: 8) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        chip(s.statusLabel, systemImage: nil, dot: s.status)
                        if s.autonomy == "autonomous" { chip(String(localized: "kernel.nodeSessions.autonomy.autonomous"), systemImage: "bolt") }
                        if let folder = s.folder { chip(folder, systemImage: "folder") }
                        if !s.model.isEmpty { chip(s.model, systemImage: "cpu") }
                        Button {
                            showDetails = true
                        } label: {
                            Text("kernel.nodeSessions.phone.details").font(.footnote.weight(.medium))
                                .padding(.horizontal, 10).frame(minHeight: 32)
                        }
                        .buttonStyle(.glass)
                        .accessibilityIdentifier("session-details")
                    }
                }
                .scrollClipDisabled()
                if s.waits && !s.ended {
                    Text(verbatim: WaitingReason.of(s.waitingReason).line)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(LiaisonColor.accent)
                        .accessibilityIdentifier("session-waiting")
                }
                if let refusal = model.refusal {
                    HStack(alignment: .top) {
                        Text(verbatim: refusal.isEmpty ? String(localized: "kernel.nodeSessions.confirm.unreachable") : refusal)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer()
                        Button { model.refusal = nil } label: { Image(systemName: "xmark").frame(minWidth: 32, minHeight: 32) }
                            .buttonStyle(.plain)
                            .accessibilityLabel(Text("native.kit.dismiss"))
                    }
                    .accessibilityIdentifier("session-refusal")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
    }

    private func chip(_ text: String, systemImage: String?, dot: String? = nil) -> some View {
        HStack(spacing: 4) {
            if let dot { StatusDot(status: dot) }
            if let systemImage { Image(systemName: systemImage).font(.caption) }
            Text(verbatim: text).font(.footnote)
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 32)
        .background(.quaternary.opacity(0.6), in: Capsule())
    }

    // ---- transcript --------------------------------------------------------------------

    private var transcript: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    header
                    if model.items.isEmpty && !model.loading {
                        Text("kernel.nodeSessions.view.empty")
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 40)
                            .accessibilityIdentifier("session-empty")
                    }
                    ForEach(model.items) { item in
                        TranscriptRow(item: item, model: model, ring: ringed.map { id in
                            if case .request(let r) = item { r.requestId == id } else { false }
                        } ?? false)
                        .padding(.horizontal, 16)
                        .id(item.id)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.bottom, 16)
            }
            .onScrollGeometryChange(for: Bool.self) { g in
                g.contentOffset.y + g.containerSize.height >= g.contentSize.height - 60
            } action: { _, bottom in
                guard bottom != atBottom else { return }
                atBottom = bottom
                if bottom { model.sawLatest() }
            }
            .overlay(alignment: .bottom) {
                if !atBottom && model.newSinceScroll > 0 {
                    Button {
                        withAnimation { proxy.scrollTo("end", anchor: .bottom) }
                        model.sawLatest()
                    } label: {
                        Text(verbatim: String(format: String(localized: "kernel.nodeSessions.transcript.jumpToLatestNew"), "\(model.newSinceScroll)"))
                            .font(.subheadline.weight(.medium))
                            .padding(.horizontal, 14).frame(minHeight: 40)
                    }
                    .buttonStyle(.glass)
                    .padding(.bottom, 12)
                    .accessibilityIdentifier("session-jump-latest")
                }
            }
            .onChange(of: model.items.count) { _, _ in
                // New output follows only while the user is at the end (never pulls them down).
                if atBottom { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: focusRequest) { _, id in
                guard let id, let item = model.items.first(where: { if case .request(let r) = $0 { r.requestId == id } else { false } }) else { return }
                proxy.scrollTo(item.id, anchor: .center)
                ringed = id
                Task {
                    try? await Task.sleep(for: .seconds(2))
                    withAnimation(.easeOut(duration: 0.6)) { ringed = nil }
                }
            }
        }
    }
}

/// One line of the transcript.
private struct TranscriptRow: View {
    let item: TranscriptItem
    let model: SessionModel
    let ring: Bool
    @State private var expanded = false

    var body: some View {
        switch item {
        case .user(_, let text):
            Text(verbatim: text)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(LiaisonColor.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        case .text(_, let text, let thinking):
            VStack(alignment: .leading, spacing: 2) {
                if thinking {
                    Text("kernel.nodeSessions.transcript.thinking").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                }
                Text(verbatim: text)
                    .font(thinking ? .subheadline : .body)
                    .foregroundStyle(thinking ? .secondary : .primary)
                    .textSelection(.enabled)
            }
        case .tool(let seq, _, let name, let argument, let result, let failed):
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    withAnimation { expanded.toggle() }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: failed ? "exclamationmark.triangle" : "wrench.and.screwdriver")
                            .foregroundStyle(.secondary)
                        Text(verbatim: name.isEmpty ? String(localized: "kernel.nodeSessions.transcript.tool") : name).font(.subheadline.weight(.medium))
                        Text(verbatim: argument).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1)
                        Spacer(minLength: 0)
                        Image(systemName: expanded ? "chevron.down" : "chevron.forward").font(.caption).foregroundStyle(.tertiary)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("session-tool-\(seq)")
                if expanded {
                    Text(verbatim: (result?.isEmpty == false ? result : nil) ?? String(localized: "kernel.nodeSessions.transcript.noResult"))
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
        case .request(let request):
            RequestCard(request: request, model: model)
                .overlay {
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(LiaisonColor.accent, lineWidth: ring ? 2 : 0)
                }
        case .status(_, let status, let reason):
            Text(verbatim: [NodeSession(id: "", title: "", status: status).statusLabel, reason].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
        case .result(_, let text, _):
            Text(verbatim: text)
                .font(.subheadline)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }
}

/// A waiting request: permission (Allow once, Allow for this session, Deny), plan
/// (Approve, Keep planning) or questions (single tap, multi-select, typed Other, then
/// Answer). Answered only by the user's own tap; answered elsewhere, it closes.
struct RequestCard: View {
    let request: TranscriptItem.Request
    let model: SessionModel
    @State private var picked: [Int: Set<String>] = [:]
    @State private var other: [Int: String] = [:]

    private var busy: Bool { model.answering.contains(request.requestId) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(title, systemImage: icon)
                .font(.subheadline.weight(.semibold))
            if request.pending {
                pendingBody
            } else {
                Text(verbatim: decisionLine)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("request-\(request.requestId)-answered")
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("request-\(request.requestId)")
    }

    private var title: LocalizedStringKey {
        switch request.kind {
        case .permission: "kernel.nodeSessions.request.permission"
        case .question: "kernel.nodeSessions.request.question"
        case .plan: "kernel.nodeSessions.request.plan"
        }
    }

    private var icon: String {
        switch request.kind {
        case .permission: "hand.raised"
        case .question: "questionmark.bubble"
        case .plan: "list.bullet.clipboard"
        }
    }

    /// web decisionLine: "Allowed once: Bash · bun test", "Answered: Formats".
    private var decisionLine: String {
        let outcome = request.outcome ?? "answered"
        let tool: String
        switch request.kind {
        case .question: tool = request.questions.first.map { $0.header ?? $0.question } ?? ""
        case .plan: tool = String(localized: "kernel.nodeSessions.request.plan")
        case .permission: tool = [request.tool, request.argument].filter { !$0.isEmpty }.joined(separator: " · ")
        }
        let key = "kernel.nodeSessions.view.decision.\(outcome)"
        let format = NSLocalizedString(key, comment: "")
        if format == key { return String(format: String(localized: "kernel.nodeSessions.view.decision.answered"), tool) }
        return String(format: format, tool)
    }

    @ViewBuilder
    private var pendingBody: some View {
        switch request.kind {
        case .permission:
            if !request.reason.isEmpty { Text(verbatim: request.reason).font(.subheadline) }
            Text(verbatim: request.tool).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            FullInputView(text: request.fullInput.isEmpty ? request.argument : request.fullInput, id: "request-\(request.requestId)-input")
            Text(verbatim: String(format: String(localized: "native.sessions.allowSessionScope"), request.tool))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            actions {
                action("kernel.nodeSessions.request.allowOnce", id: "allow", prominent: true) {
                    await model.decidePermission(request.requestId, allow: true, forSession: false)
                }
                action("kernel.nodeSessions.request.allowSession", id: "allow-session") {
                    await model.decidePermission(request.requestId, allow: true, forSession: true)
                }
                action("kernel.nodeSessions.request.deny", id: "deny") {
                    await model.decidePermission(request.requestId, allow: false, forSession: false)
                }
            }
        case .plan:
            Text(verbatim: request.plan).font(.subheadline).textSelection(.enabled)
            actions {
                action("kernel.nodeSessions.request.approvePlan", id: "approve") { await model.decidePlan(request.requestId, approve: true) }
                action("kernel.nodeSessions.request.keepPlanning", id: "keep-planning") { await model.decidePlan(request.requestId, approve: false) }
            }
        case .question:
            questions
        }
    }

    /// One question with options and no multi-select: a tap answers. Otherwise every
    /// question gets its picks (or a typed Other), then Answer.
    private var single: Bool { request.questions.count == 1 && !request.questions[0].multiSelect && !request.questions[0].options.isEmpty }

    @ViewBuilder
    private var questions: some View {
        ForEach(Array(request.questions.enumerated()), id: \.offset) { index, q in
            VStack(alignment: .leading, spacing: 6) {
                if let header = q.header { Text(verbatim: header).font(.caption.weight(.semibold)).foregroundStyle(.secondary) }
                Text(verbatim: q.question).font(.subheadline)
                ForEach(q.options, id: \.self) { option in
                    let on = picked[index]?.contains(option) == true
                    Button {
                        if single {
                            Task { await model.answerQuestions(request.requestId, answers: [q.question: option]) }
                        } else if q.multiSelect {
                            var set = picked[index] ?? []
                            if on { set.remove(option) } else { set.insert(option) }
                            picked[index] = set
                        } else {
                            picked[index] = [option]
                        }
                    } label: {
                        HStack {
                            Image(systemName: q.multiSelect ? (on ? "checkmark.square.fill" : "square") : (on ? "largecircle.fill.circle" : "circle"))
                            Text(verbatim: option)
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("request-\(request.requestId)-q\(index)-\(option)")
                }
                if !single {
                    TextField(
                        q.options.isEmpty ? "kernel.nodeSessions.steer.question.otherPlaceholder" : "kernel.nodeSessions.steer.question.other",
                        text: Binding(get: { other[index] ?? "" }, set: { other[index] = $0 }), axis: .vertical)
                        .textFieldStyle(.roundedBorder)
                        .disabled(busy)
                        .accessibilityIdentifier("request-\(request.requestId)-q\(index)-other")
                }
            }
        }
        if !single {
            let answers = QuestionAnswers.build(request.questions, picked: picked, other: other)
            Button {
                if let answers { Task { await model.answerQuestions(request.requestId, answers: answers) } }
            } label: {
                Text("kernel.nodeSessions.steer.question.submit").frame(minHeight: 36)
            }
            .buttonStyle(.glassProminent)
            .tint(LiaisonColor.accent)
            .disabled(answers == nil || busy)
            .accessibilityIdentifier("request-\(request.requestId)-submit")
        }
    }

    private func actions(@ViewBuilder _ content: () -> some View) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { content() }
            VStack(alignment: .leading, spacing: 8) { content() }
        }
    }

    @ViewBuilder
    private func action(_ title: LocalizedStringKey, id: String, prominent: Bool = false, _ run: @escaping () async -> Void) -> some View {
        if prominent {
            actionButton(title, id: id, run).buttonStyle(.glassProminent).tint(LiaisonColor.accent)
        } else {
            actionButton(title, id: id, run).buttonStyle(.glass)
        }
    }

    private func actionButton(_ title: LocalizedStringKey, id: String, _ run: @escaping () async -> Void) -> some View {
        Button {
            Task { await run() }
        } label: {
            Text(title).frame(minHeight: 36)
        }
        .disabled(busy)
        .accessibilityIdentifier("request-\(request.requestId)-\(id)")
    }
}

/// The whole input a permission request would run, monospace and selectable: the first
/// lines, then "N more lines" to show the rest. Nothing is cut once expanded.
struct FullInputView: View {
    let text: String
    let id: String
    @State private var expanded = false
    private static let folded = 6

    var body: some View {
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        let more = lines.count - Self.folded
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: expanded || more <= 0 ? text : lines.prefix(Self.folded).joined(separator: "\n"))
                .font(.caption.monospaced())
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .accessibilityIdentifier(id)
            if more > 0 {
                Button {
                    withAnimation { expanded.toggle() }
                } label: {
                    Text(verbatim: expanded ? String(localized: "native.sessions.showLess")
                        : String.localizedStringWithFormat(NSLocalizedString("native.sessions.moreLines", comment: ""), more))
                        .font(.caption.weight(.medium))
                        .frame(minHeight: 32)
                }
                .accessibilityIdentifier("\(id)-more")
            }
        }
    }
}

/// Details: what the chips leave out (branch, pull request, computer, versions, tokens).
private struct SessionDetailsSheet: View {
    let session: NodeSession
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let branch = session.branch { row("kernel.nodeSessions.header.branch", branch) }
                if let pr = session.prUrl { row("kernel.nodeSessions.header.pr", pr) }
                if let version = session.claudeCode { row("native.sessions.claudeCode", version) }
                if let effort = session.effort {
                    Text(verbatim: String(format: String(localized: "kernel.nodeSessions.header.effort"), effort))
                }
                Text(verbatim: String(format: String(localized: "kernel.nodeSessions.header.tokensInOut"),
                                      Int(session.tokensIn).formatted(), Int(session.tokensOut).formatted()))
                if let start = session.startedAt ?? session.createdAt {
                    row("native.sessions.elapsed", SessionFormat.elapsed(from: start, to: session.endedAt ?? Date()))
                }
            }
            .navigationTitle("kernel.nodeSessions.phone.details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("native.kit.done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("session-details-sheet")
    }

    private func row(_ label: LocalizedStringKey, _ value: String) -> some View {
        LabeledContent { Text(verbatim: value).textSelection(.enabled) } label: { Text(label) }
    }
}

/// The steering composer (D17, web SessionComposer): a prompt or a follow-up to the
/// running session, or the message that resumes an ended one; dictation and the wand as
/// in every composer. Stop stays in the bar, behind its confirm.
private struct SessionComposerBar: View {
    @Bindable var model: SessionModel
    let assist: ComposerAssist?
    @State private var fieldSelection: TextSelection?
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = 44

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if model.answerInCard {
                Text("kernel.nodeSessions.steer.composer.answerInCard")
                    .font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("session-answer-in-card")
            }
            if let assist, assist.wandFailed {
                Text("kernel.magicWandFailed").font(.footnote).foregroundStyle(.secondary)
            }
            GlassEffectContainer(spacing: 8) {
                if let assist, assist.dictation.state != .idle {
                    RecorderLine(assist: assist, size: control)
                } else {
                    HStack(alignment: .bottom, spacing: 8) {
                        HStack(alignment: .bottom, spacing: 4) {
                            field
                                .font(.body)
                                .lineLimit(1...6)
                                .padding(.vertical, 11)
                                .accessibilityLabel(Text(verbatim: model.composerPlaceholder))
                                .accessibilityIdentifier("session-composer-field")
                            if let assist, !model.draft.trimmingCharacters(in: .whitespaces).isEmpty {
                                WandButton(assist: assist, size: control, enabled: true)
                            }
                        }
                        .padding(.leading, 16)
                        .padding(.trailing, 4)
                        .frame(maxWidth: .infinity, minHeight: control, alignment: .leading)
                        .glassEffect(.regular.interactive(), in: RoundedRectangle(cornerRadius: min(control / 2, 28), style: .continuous))
                        if let assist, assist.dictationAvailable { MicButton(assist: assist, size: control) }
                        Button {
                            Task { await model.sendDraft() }
                        } label: {
                            Image(systemName: "arrow.up")
                                .font(.body.weight(.bold))
                                .foregroundStyle(LiaisonColor.onAccent)
                                .frame(width: control, height: control)
                        }
                        .buttonStyle(.glassProminent)
                        .buttonBorderShape(.circle)
                        .tint(LiaisonColor.accent)
                        .disabled(model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.sending)
                        .accessibilityLabel(Text("kernel.nodeSessions.steer.composer.send"))
                        .accessibilityIdentifier("session-composer-send")
                    }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("session-composer")
    }

    @ViewBuilder
    private var field: some View {
        if let assist {
            TextField(model.composerPlaceholder, text: $model.draft, selection: $fieldSelection, axis: .vertical)
            .onChange(of: fieldSelection) { _, new in
                let offsets = new?.offsets(in: model.draft)
                if offsets != assist.selection { assist.selection = offsets }
            }
            .onChange(of: assist.selection) { _, new in
                guard let new, new != fieldSelection?.offsets(in: model.draft) else { return }
                fieldSelection = TextSelection.at(new, in: model.draft)
            }
        } else {
            TextField(model.composerPlaceholder, text: $model.draft, axis: .vertical)
        }
    }
}
