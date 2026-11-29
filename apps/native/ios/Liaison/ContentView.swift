// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCore
import SwiftUI

/// The version of the shared Kotlin core the app links (apps/native/core).
enum CoreVersion {
    static var current: String { CoreInfo.shared.version() }
}

struct ContentView: View {
    var body: some View {
        VStack(spacing: 8) {
            Text("native.home.title")
                .font(.title)
            Text(String(format: String(localized: "native.home.coreVersion"), CoreVersion.current))
                .font(.body)
                .accessibilityIdentifier("core-version")
        }
    }
}

#Preview {
    ContentView()
}
