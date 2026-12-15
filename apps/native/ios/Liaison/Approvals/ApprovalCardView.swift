// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

/// One approval request, with the same rules wherever it shows (Approvals, Home's queue, a
/// conversation under the call that raised it): what will happen in plain words, who asks
/// (the agent or routine, never the person it acts for), the decide row Approve · Edit · Deny.
/// Approve sends the payloadHash of the version the person saw; Edit is a full-height sheet;
/// Deny asks for an optional reason in a small sheet, the only confirm. A decision waits out
/// its Undo window in the decision toast before it is sent.
struct ApprovalCardView: View {
    let item: ApprovalItem
    let desk: AgentDesk
    /// The server lets this user decide it (their decidable list): only then the decide row.
    var decidable = true
    /// A status line at the card's top, inside it (a conversation's "Waiting for approval").
    var status: LocalizedStringKey?

    @State private var denying = false
    @State private var showPayload = false
    /// The decide row's width: a narrow column (the iPad Home sidebar) stacks the buttons.
    @State private var rowWidth: CGFloat = .infinity
    @Environment(\.dynamicTypeSize) private var typeSize

    private var testId: String { "approval-\(item.id)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let status {
                Label { Text(status) } icon: { Image(systemName: "clock") }
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(testId).waiting")
            }
            Label {
                Text(verbatim: item.title)
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                // The acting app's square (tickets, mail, shop...): the card reads by its app first.
                AppGlyph(appId: ApprovalCardView.appId(of: item.toolName), systemImage: "checkmark.seal")
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("\(testId).title")

            if let subtitle = item.subtitle {
                Text(verbatim: subtitle).font(.subheadline).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            caution
            preview
            steps
            facts
            payloadDisclosure
            notices
            if decidable && item.isAwaitingDecision { decideRow }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(testId)
        .onAppear { desk.noteShown(item) }
        // A step loaded after the card opened binds to the version first shown of it.
        .onChange(of: desk.steps(of: item).map(\.id)) { _, _ in desk.noteShown(item) }
        .sheet(isPresented: $denying) {
            DenySheet(title: item.title, id: testId) { reason in
                denying = false
                desk.deny(item, reason: reason)
            }
        }
    }

    /// The app a tool belongs to: "tickets__reply" -> "tickets"; a bare kernel tool -> "kernel".
    static func appId(of toolName: String) -> String {
        guard let range = toolName.range(of: "__") else { return "kernel" }
        return String(toolName[..<range.lowerBound])
    }

    /// The summary split from the outside-text caution the server puts first.
    private var split: OutsideTextCaution.Split { OutsideTextCaution.shared.split(lines: item.lines) }

    /// "Asked for after this conversation read outside text": its own caution row with a mark,
    /// above what the request does, never one more line of the summary.
    @ViewBuilder private var caution: some View {
        if let text = split.caution {
            Label {
                Text(verbatim: text)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(LiaisonColor.warning)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("\(testId).caution")
        }
    }

    @ViewBuilder private var preview: some View {
        let lines = split.lines
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    Text(verbatim: line)
                        .font(.subheadline)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("\(testId).line-\(index)")
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        }
    }

    @ViewBuilder private var steps: some View {
        let steps = desk.steps(of: item)
        if steps.count > 1 {
            VStack(alignment: .leading, spacing: 6) {
                Text("kernel.approvalsUi.stepSequence").font(.subheadline.weight(.semibold))
                ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                    Text(verbatim: L10n.numbered(index, step.title))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("\(testId).steps")
        }
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let minutes = item.minutesLeft(now: Date()), item.isAwaitingDecision {
                Text(verbatim: L10n.t("kernel.approvalMinutesLeft", "\(minutes)"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("\(testId).expiry")
            }
            Text(verbatim: requestedByLine)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("\(testId).requester")
            if item.resourceOwnerId != nil {
                Text("kernel.approvalsUi.privateOwnerDecides").font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private var requestedByLine: String {
        var line = "\(L10n.t("kernel.approvalsUi.requestedBy")) \(item.requesterDisplayName)"
        if let created = item.createdAt {
            line += " · " + created.formatted(.relative(presentation: .named))
        }
        return line
    }

    private var payloadDisclosure: some View {
        DisclosureGroup(isExpanded: $showPayload) {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(item.payload) { field in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: field.key).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        Text(verbatim: field.value.display)
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("\(testId).payload.\(field.key)")
                }
            }
            .padding(.top, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
        } label: {
            Text("kernel.approvalsUi.exactPayload").font(.subheadline).foregroundStyle(.secondary)
        }
        .accessibilityIdentifier("\(testId).payload")
    }

    @ViewBuilder private var notices: some View {
        if desk.wasNotSent(approval: item.id) {
            notice("kernel.decisionToast.notSent", id: "notSent")
        }
        if let failure = desk.failure(approval: item.id) {
            notice(LocalizedStringKey(failure.key), id: "failure")
        }
        if let lastFailure = item.lastFailureMessage {
            Text(verbatim: L10n.joined(L10n.t("kernel.approvalsUi.lastAttemptFailed"), lastFailure))
                .font(.footnote).foregroundStyle(.secondary)
        }
        if decidable && item.isAwaitingDecision && desk.bundleFailed(item) {
            VStack(alignment: .leading, spacing: 8) {
                Text("native.agent.stepsLoadFailed").font(.subheadline).fixedSize(horizontal: false, vertical: true)
                SecondaryButton(title: "native.kit.retry", id: "\(testId).stepsRetry") {
                    if let bundle = item.bundleId { Task { await desk.loadBundle(bundle) } }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("\(testId).stepsFailed")
        }
        if decidable && item.isAwaitingDecision && desk.changedSinceSeen(item) {
            VStack(alignment: .leading, spacing: 8) {
                Text("kernel.approvalsUi.changedSinceOpened")
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
                SecondaryButton(title: "kernel.approvalsUi.readTheNewVersion", id: "\(testId).acknowledge") {
                    desk.acknowledge(item)
                }
            }
            .padding(12)
            .background(LiaisonColor.wellBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("\(testId).changed")
        }
    }

    private func notice(_ key: LocalizedStringKey, id: String) -> some View {
        Label {
            Text(key).font(.subheadline).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "info.circle").foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("\(testId).\(id)")
    }

    private var decideRow: some View {
        let isSequence = desk.steps(of: item).count > 1
        // Side by side, stacked at the accessibility text sizes and in a column too narrow for
        // three buttons (side by side there, Approve was squeezed into a tall pill with no word).
        // One layout per size (no ViewThatFits): a size that depends on the measuring pass loops
        // a lazy list's layout. The row's width is set by its parent, so stacking leaves it as is.
        let stacked = Self.stacksDecideRow(typeSize: typeSize, width: rowWidth, isSequence: isSequence)
        // Side by side, each action keeps its one-line width (never "Ap-/prove"), Approve first
        // and filled, the row starting at the card's leading edge.
        let layout = stacked ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 8))
        // No GlassEffectContainer here: inside a scrolling conversation it re-resolves on
        // every scroll geometry change and kept the layout from settling.
        return layout { decideButtons(isSequence: isSequence, stacked: stacked) }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { rowWidth = $0 }
    }

    /// Below this width Approve, Edit and Reject do not fit side by side with their words
    /// (each at its own one-line width); "Approve all steps" needs more.
    static let decideRowMinWidth: CGFloat = 320
    static let sequenceRowMinWidth: CGFloat = 380

    static func stacksDecideRow(typeSize: DynamicTypeSize, width: CGFloat, isSequence: Bool = false) -> Bool {
        typeSize.isAccessibilitySize || typeSize >= .xxxLarge
            || width < (isSequence ? sequenceRowMinWidth : decideRowMinWidth)
    }

    @ViewBuilder
    private func decideButtons(isSequence: Bool, stacked: Bool) -> some View {
        Group {
                PrimaryButton(
                    title: isSequence ? "kernel.approvalsUi.approveSequence" : "kernel.approvalApprove",
                    systemImage: "checkmark", id: "\(testId).approve", fullWidth: stacked, singleLine: !stacked
                ) { desk.approve(item) }
                .fixedSize(horizontal: !stacked, vertical: false)
                // A sequence's steps load first: Approve sends every step's seen hash.
                .disabled(!desk.stepsReady(item))
                if !item.editableFields.isEmpty {
                    SecondaryButton(title: "kernel.approvalEdit", id: "\(testId).edit", fullWidth: stacked, singleLine: !stacked) {
                        desk.editing = item
                    }
                    .fixedSize(horizontal: !stacked, vertical: false)
                }
                SecondaryButton(title: "kernel.approvalDeny", id: "\(testId).deny", fullWidth: stacked, singleLine: !stacked) {
                    denying = true
                }
                .fixedSize(horizontal: !stacked, vertical: false)
        }
    }
}

/// "Why are you rejecting this?" with an optional reason: the one confirm of a Deny.
struct DenySheet: View {
    let title: String
    let id: String
    let onReject: (String?) -> Void
    @State private var reason = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(verbatim: title).font(.subheadline).foregroundStyle(.secondary)
                    TextField(text: $reason, axis: .vertical) { Text("native.approvals.denyReason") }
                        .lineLimit(2...5)
                        .accessibilityIdentifier("\(id).denyReason")
                }
            }
            .navigationTitle("kernel.approvalDenyTitle")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("kernel.common.cancel") { dismiss() }
                        .accessibilityIdentifier("\(id).denyCancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.approvalDenySubmit") {
                        let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
                        onReject(trimmed.isEmpty ? nil : trimmed)
                    }
                    .accessibilityIdentifier("\(id).denyConfirm")
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

/// An approval inside a conversation, under the call that raised it: loads its request by id,
/// draws the card while it waits (the decide row only for a user the server lets decide it,
/// "Waiting for approval" for anyone else), and a quiet status line once decided. A load that
/// failed says so with Retry, never a blank.
struct InlineApprovalCard: View {
    let approvalId: String
    let desk: AgentDesk

    var body: some View {
        Group {
            if let item = desk.item(approvalId) {
                if item.isAwaitingDecision {
                    if !desk.isHidden(approval: approvalId) {
                        // One card: the waiting line is its top row, not a second shape over it.
                        ApprovalCardView(
                            item: item, desk: desk, decidable: desk.isDecidable(approvalId),
                            status: "native.agent.waitingForApprovalLong")
                    }
                } else {
                    Label {
                        Text(statusKey(item.status)).font(.footnote)
                    } icon: {
                        Image(systemName: "checkmark.seal")
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("approval-\(approvalId).status")
                }
            } else if case .failed = desk.approvalLoads[approvalId] {
                VStack(alignment: .leading, spacing: 8) {
                    Text("native.agent.approvalLoadFailed").font(.subheadline).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    SecondaryButton(title: "native.kit.retry", id: "approval-\(approvalId).retry") {
                        Task { await desk.load(approvalId: approvalId) }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("approval-\(approvalId).loadFailed")
            } else {
                ProgressView().accessibilityIdentifier("approval-\(approvalId).loading")
            }
        }
        .task(id: approvalId) {
            // The decidable list says whether this user may decide it.
            if !desk.loaded { await desk.refresh() }
            if desk.item(approvalId) == nil { await desk.load(approvalId: approvalId) }
        }
    }

    private func statusKey(_ status: String) -> LocalizedStringKey {
        switch status {
        case "approved": "kernel.approvalsUi.status.approved"
        case "denied": "kernel.approvalsUi.status.denied"
        case "expired": "kernel.approvalsUi.status.expired"
        case "cancelled": "kernel.approvalsUi.status.cancelled"
        case "withdrawn": "kernel.approvalsUi.status.withdrawn"
        default: "native.approvals.decided"
        }
    }
}
