// SPDX-License-Identifier: FSL-1.1-ALv2
import SafariServices
import SwiftUI

/// Work: Sessions (the user's sessions on their computers) and the apps that come with
/// Liaison, as native screens.
struct WorkScreen: View {
    let model: AppModel
    /// Knowledge is listed only with its read scope (permission is absence).
    @State private var canKnowledge = false

    /// A row the person did not hide in Settings > Sidebar.
    private func shows(_ id: String) -> Bool { !SidebarStore.shared.hides(id, origin: model.current?.origin) }

    var body: some View {
        List {
            Section {
                if shows("sessions") {
                    Button {
                        model.select(.sessionsList, in: nil, on: .work)
                    } label: {
                        ListRow(id: "work-sessions", title: String(localized: "kernel.nodeSessions.phone.back")) {
                            AppGlyph(appId: "sessions", systemImage: "desktopcomputer")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if shows("contacts") {
                    Button {
                        model.select(.contactsList, in: nil, on: .work)
                    } label: {
                        ListRow(id: "work-contacts", title: String(localized: "contacts.contacts")) {
                            AppGlyph(appId: "contacts", systemImage: "person.2")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if shows("tickets") {
                    Button {
                        model.select(.ticketsInbox, in: nil, on: .work)
                    } label: {
                        ListRow(id: "work-tickets", title: String(localized: "native.tickets.title")) {
                            AppGlyph(appId: "tickets", systemImage: "tray.full")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if shows("mail") {
                    Button {
                        model.select(.mail, in: nil, on: .work)
                    } label: {
                        ListRow(id: "work-mail", title: String(localized: "kernel.nav.mail")) {
                            AppGlyph(appId: "mail", systemImage: "envelope")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if shows("calendar") {
                    Button {
                        model.select(.calendar, in: nil, on: .work)
                    } label: {
                        ListRow(id: "work-calendar", title: String(localized: "kernel.nav.calendar")) {
                            AppGlyph(appId: "calendar", systemImage: "calendar")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if shows("projects") {
                    Button {
                        model.select(.projects, in: nil, on: .work)
                    } label: {
                        ListRow(id: "work-projects", title: String(localized: "projects.projects")) {
                            AppGlyph(appId: "projects", systemImage: "square.grid.3x2")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if shows("dashboards") {
                    Button {
                        model.select(.dashboards, in: nil, on: .work)
                    } label: {
                        ListRow(id: DashIds.workRow, title: String(localized: "kernel.nav.dashboards")) {
                            AppGlyph(appId: "dashboards", systemImage: "chart.bar.xaxis")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if canKnowledge, shows("knowledge") {
                    Button {
                        model.select(.knowledgeHome, in: nil, on: .work)
                    } label: {
                        ListRow(id: "work.row.knowledge", title: String(localized: "knowledge.knowledge")) {
                            AppGlyph(appId: "knowledge", systemImage: "books.vertical")
                        }
                    }
                    .buttonStyle(.plain)
                }
                if shows("agents") {
                    Button {
                        model.select(.agent(handle: "self", tab: nil), in: nil, on: .work)
                    } label: {
                        ListRow(id: "work.row.agents", title: String(localized: "kernel.nav.agents")) {
                            AppGlyph(appId: "agents", systemImage: "wand.and.stars")
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            Section {
                // The user docs (tab:kernel:help), as the web phone's Work screen opens them.
                Button {
                    model.select(.help, in: nil, on: .work)
                } label: {
                    ListRow(id: "work.row.help", title: String(localized: "kernel.help.title")) {
                        AppGlyph(appId: "help", systemImage: "book")
                    }
                }
                .buttonStyle(.plain)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("kernel.shellUi.work")
        .task(id: model.current) {
            canKnowledge = await model.knowledge?.service.permissions().read ?? false
            // Settings > Sidebar: the rows the person hid (read once per server this session).
            if let service = model.youSettings, let origin = model.current?.origin, SidebarStore.shared.hidden[origin] == nil {
                await SidebarStore.shared.load(origin: origin, service: service)
            }
        }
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
