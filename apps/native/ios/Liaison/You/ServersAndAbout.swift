// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// You > Servers (charter ui:servers): every server this device knows, the current one
/// marked; tap to switch; add another.
struct ServersScreen: View {
    let model: AppModel

    var body: some View {
        List {
            Section {
                ForEach(model.servers.servers, id: \.origin) { address in
                    Button {
                        model.switchServer(to: address)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: address.host).foregroundStyle(.primary)
                                Text(LocalizedStringKey(signedIn(address) ? "native.servers.signedIn" : "native.servers.signedOut"))
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if address == model.current {
                                Text("native.servers.current").font(.footnote).foregroundStyle(.secondary)
                                Image(systemName: "checkmark").foregroundStyle(.tint).accessibilityHidden(true)
                            }
                        }
                    }
                    .accessibilityIdentifier("server-row-\(address.host)")
                    .accessibilityAddTraits(address == model.current ? .isSelected : [])
                }
            } footer: {
                Text("native.servers.footer")
            }
            Section {
                Button {
                    model.chooseAnotherServer()
                } label: {
                    Label("native.servers.add", systemImage: "plus")
                }
                .accessibilityIdentifier("servers-add")
            }
        }
        .navigationTitle("native.servers.title")
        .accessibilityIdentifier("servers-screen")
    }

    private func signedIn(_ address: ServerAddress) -> Bool { model.servers.client(for: address).hasSession }
}

/// One open-source component the app ships (apps/native/licences/licences.json).
struct Licence: Decodable, Identifiable, Equatable {
    let name: String
    let licence: String
    let url: String
    let platforms: [String]
    var id: String { name }
}

enum Licences {
    private struct File: Decodable { let components: [Licence] }

    /// The iOS app's components, from the bundled list.
    static func load(bundle: Bundle = .main) throws -> [Licence] {
        guard let url = bundle.url(forResource: "licences", withExtension: "json") else {
            throw CocoaError(.fileNoSuchFile)
        }
        let file = try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
        return file.components.filter { $0.platforms.contains("ios") }
    }
}

/// The product's public pages, opened in the browser: French ones for a French device.
enum ProductLinks {
    static func privacy(language: String? = Bundle.main.preferredLocalizations.first) -> URL {
        page("privacy", language: language)
    }

    static func terms(language: String? = Bundle.main.preferredLocalizations.first) -> URL {
        page("terms", language: language)
    }

    private static func page(_ name: String, language: String?) -> URL {
        URL(string: language == "fr" ? "https://liaison.sh/fr/\(name)" : "https://liaison.sh/\(name)")!
    }
}

struct LicencesScreen: View {
    private let licences = (try? Licences.load()) ?? []

    var body: some View {
        List {
            Section {
                ForEach(licences) { item in
                    if let url = URL(string: item.url) {
                        Link(destination: url) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: item.name).foregroundStyle(.primary)
                                Text(verbatim: item.licence).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            } footer: {
                Text("native.about.licencesFooter")
            }
        }
        .navigationTitle("native.about.licences")
        .accessibilityIdentifier("licences-screen")
    }
}
