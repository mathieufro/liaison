// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The emoji the reaction strip and the picker offer (the web's favourites first).
enum EmojiCatalog {
    static let favourites = ["👍", "❤️", "😂", "🎉", "👀", "✅"]

    static let all: [String] = {
        let ranges: [ClosedRange<UInt32>] = [0x1F600...0x1F64F, 0x1F44D...0x1F450, 0x1F525...0x1F525, 0x1F680...0x1F6A4, 0x1F389...0x1F38A]
        let extra = ["❤️", "✅", "❌", "⭐", "🔥", "💯", "🙏", "👏", "🤝", "💡", "📌", "🚀", "⚠️", "🤔", "🙌", "💪", "☕", "📦", "🛠️", "📈"]
        var seen = Set<String>()
        var out: [String] = []
        for emoji in favourites + extra + ranges.flatMap({ $0.compactMap { Unicode.Scalar($0).map { String(Character($0)) } } })
        where seen.insert(emoji).inserted {
            out.append(emoji)
        }
        return out
    }()
}

/// A grid of emoji in a sheet; picking one calls `onPick` and closes it.
struct EmojiPickerSheet: View {
    let onPick: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .title) private var cell: CGFloat = 44

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: cell), spacing: 4)], spacing: 4) {
                    ForEach(EmojiCatalog.all, id: \.self) { emoji in
                        Button {
                            onPick(emoji)
                            dismiss()
                        } label: {
                            Text(verbatim: emoji)
                                .font(.title)
                                .frame(minWidth: cell, minHeight: cell)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(verbatim: emoji))
                        .accessibilityIdentifier("emoji-\(emoji)")
                    }
                }
                .padding()
            }
            .navigationTitle("kernel.addReaction")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("kernel.common.cancel") { dismiss() }
                        .accessibilityIdentifier("emoji-picker-cancel")
                }
            }
        }
        .accessibilityIdentifier("emoji-picker")
    }
}
