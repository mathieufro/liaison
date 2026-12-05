// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// "Merge with..." of a company (web MergeStrip), pushed: search the company to keep, pick it,
/// read what happens (its people, deals and discussion move there; this company is deleted),
/// then merge. The kept company opens in place of this one.
struct MergeCompanyScreen: View {
    let app: AppModel
    let companyId: String
    @State private var query = ""
    @State private var results: [CompanyRow] = []
    @State private var company: CompanyDetail?
    @State private var keep: CompanyRow?
    @State private var merging = false
    @State private var toast: ToastMessage?

    private var client: ContactsClient? { app.client?.contacts }

    var body: some View {
        List {
            if let keep, let company {
                Section {
                    Text(String(format: String(localized: "contacts.companies.mergeConfirm"), company.name, keep.name))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("company-merge-summary")
                    Button(role: .destructive) {
                        Task { await merge(company: company, keep: keep) }
                    } label: {
                        Text(String(format: String(localized: "contacts.companies.mergeInto"), keep.name)).frame(maxWidth: .infinity)
                    }
                    .disabled(merging || app.isOffline)
                    .accessibilityIdentifier("company-merge-confirm")
                    Button("contacts.cancel") { self.keep = nil }.accessibilityIdentifier("company-merge-back")
                }
            } else {
                Section {
                    ForEach(results) { row in
                        Button { keep = row } label: {
                            ListRow(id: "company-merge-pick-\(row.id)", title: row.name, subtitle: row.domain)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("contacts.companies.mergeSearch"))
        .task(id: query) {
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let client else { return }
            results = (try? await client.mergeCandidates(for: companyId, query: query)) ?? []
        }
        .navigationTitle("contacts.companies.mergeWith")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .task {
            guard company == nil, let client else { return }
            company = try? await client.fetchCompany(id: companyId)
        }
        .accessibilityIdentifier("merge-company")
    }

    private func merge(company: CompanyDetail, keep: CompanyRow) async {
        guard let client, !merging else { return }
        merging = true
        defer { merging = false }
        do {
            let done = try await client.mergeCompany(company.id, into: keep.id)
            guard done else {
                toast = ToastMessage(text: String(localized: "native.appSettings.pending"))
                return
            }
            app.chatToast = ToastMessage(text: String(format: String(localized: "contacts.companies.mergeDone"), company.name, keep.name))
            // The merged company is gone: drop its page and this one, then open the kept company.
            var path = app.path(for: app.selectedTab)
            while let last = path.last, last == .mergeCompany(id: companyId) || last == .company(id: companyId) { path.removeLast() }
            app.setPath(path, for: app.selectedTab)
            app.push(.company(id: keep.id))
        } catch {
            toast = ToastMessage(
                text: String(localized: error == .offline ? "native.contacts.offlineWrite" : "contacts.companies.mergeFailed"),
                systemImage: "exclamationmark.triangle")
        }
    }
}
