// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Work and You on a regular width (iPad): an app's list beside the item it opened, from one
/// tab path. The path stays the one the Router, the links and the compact stack write; the
/// columns are read from it, so a link, a size-class change or a restored path lands the same
/// in both layouts.
///
/// - The list column is the tab's own menu (Work, You) with, pushed on it, the app lists the
///   path starts with (Tickets, Mail, Projects, ...; Contacts then Companies).
/// - The detail column's root is the next screen (the opened ticket, or an app that is not a
///   list: Calendar, an agent's page, shown full width); the rest of the path is pushed inside
///   the detail.
enum ListDetailLayout {
    /// The tabs drawn as list and detail on a regular width (Home and Threads have their own).
    static let tabs: Set<AppTab> = [.work, .you]

    struct Columns: Equatable {
        /// Pushed on the menu in the list column: empty, or the app's list(s).
        var list: [AppDestination]
        /// The detail column's root; nil shows "Choose an item".
        var detail: AppDestination?
        /// Pushed inside the detail column.
        var detailPath: [AppDestination]
    }

    /// An app's index whose rows open items: it stays in the list column beside them.
    static func isList(_ destination: AppDestination) -> Bool {
        switch destination {
        case .sessionsList, .contactsList, .companiesList, .ticketsInbox, .mail, .projects, .dashboards,
            .knowledgeHome, .agentsDirectory, .appsIndex, .adminIndex, .connectionsIndex, .approvalsList:
            true
        default:
            false
        }
    }

    static func columns(of path: [AppDestination]) -> Columns {
        // The leading lists (an app's index, and a list it opens as one: Contacts > Companies)
        // stay in the list column; the first screen after them is the detail's root.
        let list = Array(path.prefix(while: isList))
        let rest = path.dropFirst(list.count)
        return Columns(list: list, detail: rest.first, detailPath: Array(rest.dropFirst()))
    }

    /// The columns shown by default: an app that is not a list (Calendar's month grid, an
    /// agent's page) takes the whole width, its menu one tap away in the sidebar button, as
    /// before; an app's list sits beside its item.
    static func visibility(of columns: Columns) -> NavigationSplitViewVisibility {
        if case .youPage = columns.detail { return .all }  // You's own page sits beside its menu
        return columns.list.isEmpty && columns.detail != nil ? .detailOnly : .all
    }

    /// The tab path after the list column's stack wrote [list]: back to the menu clears the
    /// tab, another app replaces it, and a row the list pushed (a ticket) replaces the detail.
    /// A write of the stack it already shows changes nothing.
    static func path(afterList list: [AppDestination], current: [AppDestination]) -> [AppDestination] {
        list == columns(of: current).list ? current : list
    }

    /// The tab path after the detail column's stack wrote [detailPath] (a push or a back).
    static func path(afterDetail detailPath: [AppDestination], current: [AppDestination]) -> [AppDestination] {
        let c = columns(of: current)
        guard let detail = c.detail else { return current }
        return c.list + [detail] + detailPath
    }

    /// Opening [destination] from the screen showing [source] (nil: the tab's own menu): what
    /// that screen pushed is replaced. On a compact width the source is the top screen, so this
    /// is a push; beside a list it changes the detail instead of stacking items.
    static func select(_ destination: AppDestination, in source: AppDestination?, path: [AppDestination]) -> [AppDestination] {
        guard let source else { return [destination] }
        guard let i = path.lastIndex(of: source) else { return path + [destination] }
        return Array(path.prefix(through: i)) + [destination]
    }
}

extension EnvironmentValues {
    /// Inside the list column of a split (an iPad, about 320 pt wide): a list screen keeps its
    /// title readable there, its secondary toolbar actions (Select) fold into a menu.
    @Entry var inListColumn: Bool = false
}
