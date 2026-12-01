// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Images full screen (web `ImageLightbox`): swipe between them, pinch or double-tap to
/// zoom, Share, Save and Print from the bottom bar; Close dismisses.
struct ImageLightbox: View {
    let images: [AttachmentItem]
    let start: Int
    let loader: AttachmentImageLoading
    let actions: FileActions
    let onDismiss: () -> Void
    @State private var page: Int?

    var body: some View {
        let current = images[min(max(page ?? start, 0), images.count - 1)]
        ZStack {
            Color.black.ignoresSafeArea()
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(Array(images.enumerated()), id: \.element.id) { index, item in
                        ZoomableImage(item: item, loader: loader)
                            .containerRelativeFrame([.horizontal, .vertical])
                            .id(index)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollIndicators(.hidden)
            .scrollPosition(id: $page)
            .ignoresSafeArea()
        }
        .safeAreaInset(edge: .top) {
            HStack(spacing: 12) {
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.body.weight(.semibold))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .accessibilityLabel(Text("kernel.close"))
                .accessibilityIdentifier(SharedTags.lightboxClose)
                Text(verbatim: images.count > 1 ? SharedText.format("native.sharedFiles.imageOf", String((page ?? start) + 1), String(images.count)) : current.name)
                    .font(.headline)
                    .foregroundStyle(.white)
                    .lineLimit(2)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
        }
        .safeAreaInset(edge: .bottom) {
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 24) {
                    bar("square.and.arrow.up", "native.tickets.shareFile", SharedTags.lightboxShare) { actions.share(current) }
                    bar("square.and.arrow.down", "native.sharedFiles.save", SharedTags.lightboxSave) { actions.save(current) }
                    bar("printer", "native.tickets.printFile", SharedTags.lightboxPrint) { actions.print(current) }
                }
            }
            .padding(.bottom, 8)
        }
        .environment(\.colorScheme, .dark)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SharedTags.lightbox)
        .onAppear { if page == nil { page = start } }
    }

    private func bar(_ symbol: String, _ label: LocalizedStringKey, _ id: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.title3)
                .frame(width: 52, height: 52)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .accessibilityLabel(Text(label))
        .accessibilityIdentifier(id)
    }
}

/// One picture of the lightbox: fits the screen; pinch zooms up to 5x, a double tap toggles
/// 2.5x, a drag pans only while zoomed (at 1x a swipe pages to the next image).
private struct ZoomableImage: View {
    let item: AttachmentItem
    let loader: AttachmentImageLoading
    @State private var image: UIImage?
    @State private var missing = false
    @State private var scale: CGFloat = 1
    @State private var base: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var lastOffset: CGSize = .zero

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .scaleEffect(scale)
                    .offset(offset)
                    .gesture(
                        MagnifyGesture()
                            .onChanged { scale = min(max(base * $0.magnification, 1), 5) }
                            .onEnded { _ in
                                base = scale
                                if scale <= 1 { reset() }
                            }
                    )
                    .simultaneousGesture(scale > 1 ? pan : nil)
                    .onTapGesture(count: 2) {
                        withAnimation(.snappy) {
                            if scale > 1 { reset() } else { scale = 2.5; base = 2.5 }
                        }
                    }
                    .accessibilityLabel(Text(verbatim: item.name))
                    .accessibilityAddTraits(.isImage)
            } else if missing {
                Text("knowledge.files.unavailable").foregroundStyle(.white)
            } else {
                ProgressView { Text("knowledge.files.loading") }
                    .tint(.white)
                    .foregroundStyle(.white.opacity(0.7))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: item.id) {
            let loaded = await loader.image(item, thumbnail: false)
            image = loaded
            missing = loaded == nil
        }
    }

    private var pan: some Gesture {
        DragGesture()
            .onChanged { offset = CGSize(width: lastOffset.width + $0.translation.width, height: lastOffset.height + $0.translation.height) }
            .onEnded { _ in lastOffset = offset }
    }

    private func reset() {
        scale = 1
        base = 1
        offset = .zero
        lastOffset = .zero
    }
}
