// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

extension View {
    /// For a pushed screen whose actions sit in a `.bottomBar` toolbar. On iPhone the floating
    /// tab bar draws over that toolbar and hides every action in it (P8 walk: a mail
    /// conversation's Reply, Forward, Star, Archive; the calendar's previous / next), so the tab
    /// bar steps aside on such a screen, as in Mail. iPad keeps its tabs at the top.
    func bottomBarActionsClearTheTabBar() -> some View { modifier(BottomBarActionsClearTheTabBar()) }

    /// For a pushed screen whose job is a conversation with a composer or reply bar at its foot
    /// (a thread, a DM, an agent chat or session, a ticket, a mail conversation): on iPhone the
    /// conversation replaces the tab bar, as in Messages and Mail. The composer sits on the
    /// bottom safe area, back is the navigation bar's (and the edge swipe), and the tab bar
    /// returns on pop. A regular width (iPad) keeps its sidebar and tabs (D34).
    func conversationReplacesTheTabBar() -> some View { modifier(BottomBarActionsClearTheTabBar()) }
}

private struct BottomBarActionsClearTheTabBar: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
        content.toolbar(sizeClass == .regular ? .automatic : .hidden, for: .tabBar)
    }
}
