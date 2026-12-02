// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

extension View {
    /// For a pushed screen whose actions sit in a `.bottomBar` toolbar. On iPhone the floating
    /// tab bar draws over that toolbar and hides every action in it (P8 walk: a mail
    /// conversation's Reply, Forward, Star, Archive; the calendar's previous / next), so the tab
    /// bar steps aside on such a screen, as in Mail. iPad keeps its tabs at the top.
    func bottomBarActionsClearTheTabBar() -> some View { modifier(BottomBarActionsClearTheTabBar()) }
}

private struct BottomBarActionsClearTheTabBar: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
        content.toolbar(sizeClass == .regular ? .automatic : .hidden, for: .tabBar)
    }
}
