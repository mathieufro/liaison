// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

/// An app's entity, as `/detail/<app>/<entity>/<id>` names it (charter `tab:kernel:detail`).
struct DetailTarget: Equatable, Sendable {
    let app: String
    let entity: String
    let entityId: String
    var orderId: String? = nil

    /// The same entity's web link: where Open in browser goes when this version cannot show it
    /// (the web resolves an external-only entity, a Shopify order, to the store's own page).
    var webPath: String {
        let id = entityId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? entityId
        return "/detail/\(app)/\(entity)/\(id)"
    }
}

/// Where a detail target opens: an in-tree entity on its own native screen, an add-on's entity
/// in its detail view in the container (T6.3), anything else (an in-tree screen this version
/// does not have yet, an add-on not drawn here) on a calm placeholder. Never a raw id.
enum DetailRoute: Equatable {
    case screen(AppDestination)
    case later

    /// An in-tree entity opens its own native screen, the one a search hit or an attention link
    /// opens (core Router.entityDestination: ticket, mail conversation, project, task, event,
    /// knowledge page, contact, company, Read and sign...); anything else goes to the container.
    static func of(_ target: DetailTarget) -> DetailRoute {
        guard target.orderId == nil else { return .later }
        let destination = AppDestination(Router.shared.entityDestination(
            app: target.app, type: target.entity, entityId: target.entityId, threadId: nil, messageId: nil))
        if case .attentionEntity = destination { return .later }
        return .screen(destination)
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
            AddOnViewHost(app: model, resolve: { dir in
                dir.detail(app: target.app, entity: target.entity, id: target.entityId, orderId: target.orderId)
            }) {
                // Never a screen that opens nothing (Android's rule too): the item opens on the web
                // meanwhile. P8 walk: a Shopify order link said "Opens in a later version", no way on.
                ElsewhereScreen(model: model, webPath: target.webPath)
            }
        }
    }
}
