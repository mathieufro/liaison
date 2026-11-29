// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Records where essential text landed, so tests can prove it is not clipped.
///
/// Components mark their essential text with `.layoutProbe(id)`. That text is
/// also `fixedSize(vertical:)`, so if a container ever runs out of room the
/// text overflows instead of truncating, and a frame outside the rendered bounds
/// shows it. In the app no recorder is set and the probe does nothing.
@MainActor
final class LayoutProbeRecorder {
    static let space = "liaison-layout-probe"
    private(set) var frames: [String: CGRect] = [:]

    func record(_ id: String, _ frame: CGRect) {
        frames[id] = frame
    }
}

extension EnvironmentValues {
    @Entry var layoutProbe: LayoutProbeRecorder? = nil
}

private struct LayoutProbeModifier: ViewModifier {
    let id: String
    @Environment(\.layoutProbe) private var recorder

    func body(content: Content) -> some View {
        if let recorder {
            content.background(
                GeometryReader { proxy in
                    let frame = proxy.frame(in: .named(LayoutProbeRecorder.space))
                    let _ = recorder.record(id, frame)
                    Color.clear
                }
            )
        } else {
            content
        }
    }
}

extension View {
    /// Marks essential text for the no-clipping layout tests.
    func layoutProbe(_ id: String) -> some View {
        modifier(LayoutProbeModifier(id: id))
    }
}
