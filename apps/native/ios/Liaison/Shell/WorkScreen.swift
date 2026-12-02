// SPDX-License-Identifier: FSL-1.1-ALv2
import SafariServices
import SwiftUI

/// Work: Sessions (the user's sessions on their computers) and the in-tree apps that are
/// native so far (contacts, tickets, mail, calendar, projects).
struct WorkScreen: View {
    let model: AppModel
    /// Knowledge is listed only with its read scope (permission is absence).
    @State private var canKnowledge = false

    var body: some View {
        List {
            Section {
                Button {
                    model.push(.sessionsList, on: .work)
                } label: {
                    ListRow(id: "work-sessions", title: String(localized: "kernel.nodeSessions.phone.back")) {
                        Image(systemName: "desktopcomputer")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
                Button {
                    model.push(.contactsList, on: .work)
                } label: {
                    ListRow(id: "work-contacts", title: String(localized: "contacts.contacts")) {
                        Image(systemName: "person.2")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
                Button {
                    model.push(.ticketsInbox, on: .work)
                } label: {
                    ListRow(id: "work-tickets", title: String(localized: "native.tickets.title")) {
                        Image(systemName: "tray.full")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
                Button {
                    model.push(.mail, on: .work)
                } label: {
                    ListRow(id: "work-mail", title: String(localized: "kernel.nav.mail")) {
                        Image(systemName: "envelope")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
                Button {
                    model.push(.calendar, on: .work)
                } label: {
                    ListRow(id: "work-calendar", title: String(localized: "kernel.nav.calendar")) {
                        Image(systemName: "calendar")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
                Button {
                    model.push(.projects, on: .work)
                } label: {
                    ListRow(id: "work-projects", title: String(localized: "projects.projects")) {
                        Image(systemName: "square.grid.3x2")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
                Button {
                    model.push(.dashboards, on: .work)
                } label: {
                    ListRow(id: DashIds.workRow, title: String(localized: "kernel.nav.dashboards")) {
                        Image(systemName: "chart.bar.xaxis")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
                if canKnowledge {
                    Button {
                        model.push(.knowledgeHome, on: .work)
                    } label: {
                        ListRow(id: "work.row.knowledge", title: String(localized: "knowledge.knowledge")) {
                            Image(systemName: "books.vertical")
                                .font(.title3)
                                .foregroundStyle(LiaisonColor.accent)
                                .frame(width: 32)
                        }
                    }
                    .buttonStyle(.plain)
                }
                Button {
                    model.push(.agent(handle: "self", tab: nil), on: .work)
                } label: {
                    ListRow(id: "work.row.agents", title: String(localized: "kernel.nav.agents")) {
                        Image(systemName: "wand.and.stars")
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
            }
            Section {
                Text("native.shell.workMessage")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("work-coming")
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("kernel.shellUi.work")
        .task(id: model.current) { canKnowledge = await model.knowledge?.service.permissions().read ?? false }
        .accessibilityIdentifier("work-list")
    }
}

/// An item the phone does not show yet: it says so calmly, with Open in browser.
struct ElsewhereScreen: View {
    let model: AppModel
    let webPath: String
    @State private var showWeb = false

    private var url: URL? {
        guard let origin = model.current?.origin else { return nil }
        return URL(string: origin + webPath)
    }

    var body: some View {
        ContentUnavailableView {
            Label("native.shell.destinationTitle", systemImage: "arrow.up.forward.app")
        } description: {
            Text("native.shell.destinationMessage")
        } actions: {
            if url != nil {
                PrimaryButton(title: "kernel.help.openInBrowser", id: "elsewhere-open") { showWeb = true }
            }
        }
        .accessibilityElement(children: .contain)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showWeb) {
            if let url { SafariView(url: url).ignoresSafeArea() }
        }
        .accessibilityIdentifier("destination-pending")
    }
}

/// The system browser sheet (the user's own signed-in web session).
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
