// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// "Merge with..." (pushed): pick the duplicate, compare the fields, then "Confirm Merge".
/// The contact this screen opened from is kept; the picked one is absorbed into it.
struct MergeContactScreen: View {
    let app: AppModel
    let contactId: String
    @State private var query = ""
    @State private var results: [ContactRow] = []
    @State private var target: ContactDetail?
    @State private var source: ContactRow?
    @State private var merging = false
    @State private var toast: ToastMessage?
    @Environment(\.dismiss) private var dismiss

    private var client: ContactsClient? { app.client?.contacts }

    var body: some View {
        List {
            Section { Text("contacts.mergeDescription").foregroundStyle(.secondary) }
            if let source, let target {
                Section("contacts.mergeContacts") {
                    compare("contacts.fieldLabel.name", target.name, source.name)
                    compare("contacts.fieldLabel.email", target.email, source.email)
                    compare("contacts.fieldLabel.phone", target.phone, source.phone)
                    compare("contacts.fieldLabel.company", target.company, source.company)
                }
                Section {
                    Text(String(format: String(localized: "contacts.mergeAbsorbs"), name(target.row), name(source)))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("merge-summary")
                    if let email = source.email, email != target.email {
                        Text(String(format: String(localized: "contacts.willBeDiscarded"), email))
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Button(role: .destructive) {
                        Task { await merge(source: source, target: target) }
                    } label: {
                        Text("contacts.confirmMerge").frame(maxWidth: .infinity)
                    }
                    .disabled(merging)
                    .accessibilityIdentifier("merge-confirm")
                    Button("contacts.back") { self.source = nil }.accessibilityIdentifier("merge-back")
                }
            } else {
                Section {
                    ForEach(results.filter { $0.id != contactId }) { row in
                        Button { source = row } label: {
                            ListRow(id: "merge-pick-\(row.id)", title: name(row), subtitle: row.email)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .searchable(text: $query, prompt: Text("contacts.searchContacts"))
        .onSubmit(of: .search) { Task { await search() } }
        .navigationTitle("contacts.mergeWith")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .task {
            guard target == nil, let client else { return }
            target = try? await client.fetchContact(id: contactId)
            query = target?.name ?? ""
            await search()
        }
        .accessibilityIdentifier("merge-contact")
    }

    private func name(_ row: ContactRow) -> String { row.displayName }

    private func compare(_ label: LocalizedStringKey, _ kept: String?, _ other: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.footnote).foregroundStyle(.secondary)
            Text(kept?.isEmpty == false ? kept! : String(localized: "contacts.empty"))
            if let other, !other.isEmpty, other != kept {
                Text(other).font(.subheadline).foregroundStyle(.secondary).strikethrough()
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func search() async {
        guard let client else { return }
        let q = query.trimmingCharacters(in: .whitespaces)
        results = (try? await client.fetchContacts(page: 1, query: q.isEmpty ? nil : q, mode: .all, groupId: nil))?.rows ?? []
    }

    private func merge(source: ContactRow, target: ContactDetail) async {
        guard let client, !merging else { return }
        merging = true
        defer { merging = false }
        do {
            _ = try await client.mergeContacts(sourceId: source.id, targetId: target.id)
            app.chatToast = ToastMessage(text: String(localized: "contacts.contactsMerged"))
            dismiss()
        } catch {
            toast = ToastMessage(
                text: String(localized: error == .offline ? "native.contacts.offlineWrite" : "native.contacts.mergeFailed"),
                systemImage: "exclamationmark.triangle")
        }
    }
}
