// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import SwiftUI

/// Sample data for previews and the kit's rendering tests. Debug builds only:
/// it is never shown in the shipped app, so it is not catalog copy.
enum DesignKitSamples {
    static var sectionTitle: LocalizedStringKey { "Today" }
    static var sectionAction: LocalizedStringKey { "See all" }
    static var emptyTitle: LocalizedStringKey { "No open tickets" }
    static var emptyMessage: LocalizedStringKey { "New customer requests show up here as they arrive." }
    static var emptyAction: LocalizedStringKey { "New ticket" }
    static var errorTitle: LocalizedStringKey { "Tickets did not load" }
    static var errorMessage: LocalizedStringKey { "The server did not answer in time. Check your connection, then try again." }
    static var primaryTitle: LocalizedStringKey { "Send reply" }
    static var secondaryTitle: LocalizedStringKey { "Save draft" }
    static let toast = ToastMessage(text: "Reply sent to Jonas Weber")
    static let payload = [
        ApprovalPayloadRow(id: "to", label: "To", value: "jonas.weber@example.com"),
        ApprovalPayloadRow(id: "subject", label: "Subject", value: "Your replacement keyboard ships Monday"),
        ApprovalPayloadRow(id: "attachment", label: "Attachment", value: "Shipping label 4471.pdf"),
    ]
    static let thinking =
        "Jonas wrote twice about the same order. The first unit arrived with a dead key row, and the warehouse confirmed a replacement went out Friday, so the reply should give him the tracking number and the Monday delivery date."
}

/// Every LiaisonUI component on one scrolling page, split in two halves so a
/// render at AX5 stays a sensible size.
struct DesignKitGallery: View {
    enum Page { case foundations, agent }
    let page: Page
    @State private var draft = "Thanks Jonas, the replacement"

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            switch page {
            case .foundations: foundations
            case .agent: agent
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.screenBackground)
        .liaisonTheme()
    }

    @ViewBuilder private var foundations: some View {
        SectionHeader(
            title: DesignKitSamples.sectionTitle, id: "gallery.section",
            actionTitle: DesignKitSamples.sectionAction, action: {})
        VStack(spacing: 0) {
            ListRow(
                id: "gallery.row.unread", title: "Jonas Weber",
                subtitle: "The replacement arrived but the second key row still does not respond.",
                isUnread: true, badgeCount: 3
            ) {
                Avatar(name: "Jonas Weber")
            } accessory: {
                EmptyView()
            }
            Divider().padding(.leading, 52)
            ListRow(
                id: "gallery.row.agent", title: "Claire's agent",
                subtitle: "Drafted a reply for the dealer order from Lyon."
            ) {
                Avatar(name: "Claire Martin", isAgent: true)
            } accessory: {
                Image(systemName: "chevron.right").foregroundStyle(.tertiary).accessibilityHidden(true)
            }
            Divider().padding(.leading, 52)
            ListRow(id: "gallery.row.read", title: "Quarterly stock count", subtitle: "Due Friday") {
                Image(systemName: "checklist").font(.title3).foregroundStyle(.secondary).frame(width: 40)
            }
        }
        .padding(.horizontal, 14)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.card, style: .continuous))

        HStack(spacing: 14) {
            Avatar(name: "Amina Cherif", id: "gallery.avatar.person")
            Avatar(name: "Lucas Pereira", isAgent: true, id: "gallery.avatar.agent")
            Avatar(name: "Margot", baseSize: 32)
        }

        HStack {
            OfflineBanner()
            Spacer(minLength: 0)
        }
        ToastView(message: DesignKitSamples.toast)

        GlassEffectContainer(spacing: 10) {
            VStack(alignment: .leading, spacing: 10) {
                PrimaryButton(title: DesignKitSamples.primaryTitle, systemImage: "paperplane", id: "gallery.primary") {}
                SecondaryButton(title: DesignKitSamples.secondaryTitle, id: "gallery.secondary") {}
            }
        }

        EmptyState(
            title: DesignKitSamples.emptyTitle, systemImage: "tray", message: DesignKitSamples.emptyMessage,
            actionTitle: DesignKitSamples.emptyAction, action: {}
        )
        // Full height here; on a real screen the view scrolls inside the space it gets.
        .fixedSize(horizontal: false, vertical: true)
        ErrorState(title: DesignKitSamples.errorTitle, message: DesignKitSamples.errorMessage) {}
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var agent: some View {
        ApprovalCard(
            id: "gallery.approval", title: "Send the reply to Jonas Weber",
            summary: "Claire's agent wants to email the customer with the tracking number and delivery date.",
            rows: DesignKitSamples.payload, onApprove: {}, onDeny: {}, onEdit: {})
        ToolCallCard(id: "gallery.tool.running", toolName: "Search orders", state: .running)
        ToolCallCard(
            id: "gallery.tool.done", toolName: "Read ticket 4471", state: .succeeded,
            input: #"{ "ticket": 4471 }"#,
            result: #"{ "status": "open", "customer": "Jonas Weber", "messages": 6 }"#,
            initiallyExpanded: true)
        ToolCallCard(
            id: "gallery.tool.failed", toolName: "Create shipping label", state: .failed,
            input: #"{ "order": "R-2291" }"#, result: "The carrier refused the address: postcode missing.")
        ThinkingBlock(id: "gallery.thinking.live", text: DesignKitSamples.thinking, isStreaming: true)
        ThinkingBlock(id: "gallery.thinking.done", text: DesignKitSamples.thinking, isStreaming: false)
        ComposerBar(text: $draft, canSend: true, onAttach: {}, onSend: {})
    }
}

#Preview("Foundations") {
    ScrollView { DesignKitGallery(page: .foundations) }
}

#Preview("Foundations, AX5, dark") {
    ScrollView { DesignKitGallery(page: .foundations) }
        .dynamicTypeSize(.accessibility5)
        .preferredColorScheme(.dark)
}

#Preview("Agent") {
    ScrollView { DesignKitGallery(page: .agent) }
}

#Preview("Agent, AX5, dark") {
    ScrollView { DesignKitGallery(page: .agent) }
        .dynamicTypeSize(.accessibility5)
        .preferredColorScheme(.dark)
}

#Preview("List row") {
    List {
        ListRow(id: "p.row", title: "Jonas Weber", subtitle: "Second key row", isUnread: true, badgeCount: 2)
        ListRow(id: "p.row2", title: "Quarterly stock count")
    }
}

#Preview("Approval card") {
    ApprovalCard(
        id: "p.approval", title: "Send the reply to Jonas Weber", summary: "Email with tracking number.",
        rows: DesignKitSamples.payload, onApprove: {}, onDeny: {}, onEdit: {}
    ).padding()
}

#Preview("Tool call card") {
    ToolCallCard(
        id: "p.tool", toolName: "Read ticket 4471", state: .succeeded, input: "{}", result: "{}",
        initiallyExpanded: true
    ).padding()
}

#Preview("Thinking block") {
    ThinkingBlock(id: "p.thinking", text: DesignKitSamples.thinking, isStreaming: true).padding()
}

#Preview("Avatar") {
    HStack { Avatar(name: "Amina Cherif"); Avatar(name: "Claire Martin", isAgent: true) }
}

#Preview("States") {
    VStack {
        OfflineBanner()
        EmptyState(title: DesignKitSamples.emptyTitle, systemImage: "tray")
        ErrorState(title: DesignKitSamples.errorTitle) {}
    }
}

#Preview("Toast") {
    @Previewable @State var message: ToastMessage? = DesignKitSamples.toast
    Color.clear.toast($message)
}

#Preview("Buttons") {
    VStack {
        PrimaryButton(title: DesignKitSamples.primaryTitle, id: "p.primary") {}
        SecondaryButton(title: DesignKitSamples.secondaryTitle, id: "p.secondary") {}
    }
}

#Preview("Composer") {
    @Previewable @State var text = ""
    VStack { Spacer(); ComposerBar(text: $text, canSend: false, onAttach: {}, onSend: {}) }
}
#endif
