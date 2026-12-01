// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// An app's entity, as `/detail/<app>/<entity>/<id>` names it (charter `tab:kernel:detail`).
struct DetailTarget: Equatable, Sendable {
    let app: String
    let entity: String
    let entityId: String
}

/// Where a detail target opens: an in-tree entity on its own native screen, anything else
/// (an add-on's panel, or an in-tree screen this version does not have yet) on a calm
/// placeholder until the app container (P6) or that screen lands. Never a raw id.
enum DetailRoute: Equatable {
    case screen(AppDestination)
    case later

    /// The in-tree entities this version shows natively.
    static func of(_ target: DetailTarget) -> DetailRoute {
        guard target.app == "kernel" || target.app == "contacts" else { return .later }
        switch target.entity {
        case "contact": return .screen(.contact(id: target.entityId))
        case "company": return .screen(.company(id: target.entityId))
        case "client_action": return .screen(.clientAction(id: target.entityId))
        default: return .later
        }
    }
}

struct DetailDispatchScreen: View {
    let model: AppModel
    let target: DetailTarget

    var body: some View {
        switch DetailRoute.of(target) {
        case .screen(let destination):
            DestinationScreen(model: model, destination: destination)
        case .later:
            EmptyState(
                title: "native.detail.laterTitle", systemImage: "square.stack",
                message: "native.detail.laterMessage", id: "detail-later")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}
