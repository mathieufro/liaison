// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// The call card in a conversation (ui:call-card, web CallCard.tsx): status and the people for
/// every thread member; once the call is over, Transcript and Summary for the people in the call,
/// each opening its Knowledge document (D64). Everyone else sees "Summary visible to the people in
/// the call". What it shows is decided by the core (`CallCards.view`), the same rules as Android.
struct CallCardRow: View {
    let meta: CallCardMeta
    let me: String
    /// A thread member's name by id ("" when unknown).
    let name: (String) -> String

    var body: some View {
        let view = CallCards.shared.view(meta: meta, me: me)
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: view.missedIcon ? "phone.arrow.down.left" : "phone")
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                Text(verbatim: Self.status(view))
                    .font(.subheadline.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("call.card.status")
            }
            if !view.peopleIds.isEmpty {
                HStack(spacing: 4) {
                    ForEach(view.peopleIds, id: \.self) { id in
                        let n = name(id)
                        Avatar(name: n.isEmpty ? "?" : n, seed: id, baseSize: 24)
                            .accessibilityLabel(Text(verbatim: n))
                            .accessibilityIdentifier("call.card.person.\(id)")
                    }
                }
            }
            if let time = Self.time(view.transcriptionOffAt) {
                Text(verbatim: String(format: String(localized: "calls.ui.transcribedUntil"), time))
                    .font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("call.card.transcribedUntil")
            }
            if view.membersOnly {
                Text("calls.ui.summaryMembersOnly")
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("call.card.membersOnly")
            }
            if view.transcriptDocumentId != nil || view.summaryDocumentId != nil {
                HStack(spacing: 12) {
                    if let id = view.transcriptDocumentId {
                        NavigationLink(value: AppDestination.knowledgeDocument(id: id)) {
                            Label("calls.ui.transcript", systemImage: "doc.text")
                        }
                        .accessibilityIdentifier("call.card.transcript")
                    }
                    if let id = view.summaryDocumentId {
                        NavigationLink(value: AppDestination.knowledgeDocument(id: id)) {
                            Label("calls.ui.summary", systemImage: "doc.text")
                        }
                        .accessibilityIdentifier("call.card.summary")
                    }
                }
                .font(.subheadline)
                .frame(minHeight: 44)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("call.card")
    }

    /// "Calling…", "Call in progress", "Call · 4:07", "Missed call", "Declined call", "Call ended: connection lost".
    static func status(_ view: CallCardView) -> String {
        switch view.line {
        case .ringing: String(localized: "calls.ui.cardRinging")
        case .inProgress: String(localized: "calls.ui.inProgress")
        case .missed: String(localized: "calls.ui.cardMissed")
        case .declined: String(localized: "calls.ui.cardDeclined")
        case .failed: String(localized: "calls.ui.cardFailed")
        case .duration: String(format: String(localized: "calls.ui.cardDuration"), view.duration ?? "")
        default: String(localized: "calls.ui.cardTitle")
        }
    }

    /// The local short time of an ISO timestamp, nil when unreadable.
    static func time(_ iso: String?) -> String? {
        guard let iso else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        return date?.formatted(date: .omitted, time: .shortened)
    }
}
