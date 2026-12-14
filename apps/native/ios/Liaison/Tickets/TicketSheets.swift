// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Assign: Assign to me, Unassign, then the members (a pick list, not a popup form).
struct TicketAssignSheet: View {
    let members: [TicketMember]
    let meId: String?
    let onPick: (String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var filter = ""

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if let meId {
                        Button("tickets.assignToMe", systemImage: "person.crop.circle.badge.checkmark") { pick(meId) }
                            .accessibilityIdentifier("assign-me")
                    }
                    Button("native.tickets.unassign", systemImage: "person.crop.circle.badge.xmark") { pick(nil) }
                        .accessibilityIdentifier("assign-none")
                }
                Section("native.tickets.members") {
                    ForEach(shown) { member in
                        Button {
                            pick(member.id)
                        } label: {
                            HStack(spacing: 10) {
                                Avatar(name: member.name, seed: member.id, baseSize: 28)
                                Text(member.name).foregroundStyle(.primary)
                            }
                        }
                        .accessibilityIdentifier("assign-\(member.id)")
                    }
                }
            }
            .searchable(text: $filter)
            .navigationTitle("native.tickets.assign")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.cancel") { dismiss() }.accessibilityIdentifier("assign-cancel")
                }
            }
        }
        .accessibilityIdentifier("assign-sheet")
    }

    private var shown: [TicketMember] {
        let f = filter.trimmingCharacters(in: .whitespaces)
        return f.isEmpty ? members : members.filter { $0.name.localizedCaseInsensitiveContains(f) }
    }

    private func pick(_ id: String?) {
        onPick(id)
        dismiss()
    }
}

/// Close: a reason, an optional final reply, one confirm (trivial confirm).
struct TicketCloseSheet: View {
    let count: Int
    let onClose: (String, String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var reason = "resolved"
    @State private var reply = ""

    var body: some View {
        NavigationStack {
            Form {
                Picker("native.tickets.closeReason", selection: $reason) {
                    ForEach(TicketLabels.closeReasons, id: \.self) { r in
                        Text(TicketLabels.closeReason(r)).tag(r)
                    }
                }
                .pickerStyle(.inline)
                .accessibilityIdentifier("close-reason")
                Section("tickets.finalReplyOptional") {
                    TextField("tickets.finalReplyOptional", text: $reply, axis: .vertical)
                        .lineLimit(3...8)
                        .accessibilityIdentifier("close-final-reply")
                }
            }
            .navigationTitle(count > 1 ? String(format: String(localized: "native.tickets.closeCount"), "\(count)") : String(localized: "native.tickets.closeTicket"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.cancel") { dismiss() }.accessibilityIdentifier("close-cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("native.tickets.close") {
                        onClose(reason, reply)
                        dismiss()
                    }
                    .accessibilityIdentifier("close-confirm")
                }
            }
        }
        .accessibilityIdentifier("close-sheet")
    }
}

/// A one-choice list (priority, status, move to inbox).
struct TicketChoiceSheet: View {
    let title: LocalizedStringKey
    let options: [(String, String)]
    var current: String?
    let id: String
    let onPick: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(options, id: \.0) { option in
                    Button {
                        onPick(option.0)
                        dismiss()
                    } label: {
                        HStack {
                            Text(option.1).foregroundStyle(.primary)
                            Spacer()
                            if option.0 == current { Image(systemName: "checkmark").foregroundStyle(LiaisonColor.accent) }
                        }
                    }
                    .accessibilityIdentifier("\(id)-\(option.0)")
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.cancel") { dismiss() }.accessibilityIdentifier("\(id)-cancel")
                }
            }
        }
        .accessibilityIdentifier(id)
    }
}

/// A short text the person writes before an action (nudge message, merge target): a
/// full-height sheet, never a popup.
struct TicketTextSheet: View {
    let title: LocalizedStringKey
    let label: LocalizedStringKey
    let action: LocalizedStringKey
    var initial = ""
    var multiline = true
    let id: String
    let onSubmit: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""

    var body: some View {
        NavigationStack {
            Form {
                Section(label) {
                    TextField(label, text: $text, axis: multiline ? .vertical : .horizontal)
                        .lineLimit(multiline ? 4...12 : 1...1)
                        .textInputAutocapitalization(multiline ? .sentences : .never)
                        .accessibilityIdentifier("\(id)-field")
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("native.tickets.cancel") { dismiss() }.accessibilityIdentifier("\(id)-cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(action) {
                        onSubmit(text)
                        dismiss()
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("\(id)-submit")
                }
            }
        }
        .onAppear { if text.isEmpty { text = initial } }
        .presentationDetents([.large])
        .accessibilityIdentifier(id)
    }
}
