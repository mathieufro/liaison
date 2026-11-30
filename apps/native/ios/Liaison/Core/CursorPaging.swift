// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Follows a list's cursor from the first page until the server says there is no more.
@MainActor
enum CursorPaging {
    /// Every item of every page, in order. `fetch` answers a page's items and the cursor of
    /// the next page (nil: the last page). Stops after `maxPages`, and when a server
    /// answers the same cursor twice.
    static func all<Item>(
        maxPages: Int, fetch: (String?) async throws -> (items: [Item], next: String?)
    ) async rethrows -> [Item] {
        var items: [Item] = []
        var cursor: String?
        for _ in 0..<maxPages {
            let page = try await fetch(cursor)
            items += page.items
            guard let next = page.next, next != cursor else { break }
            cursor = next
        }
        return items
    }
}
