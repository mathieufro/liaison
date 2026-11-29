// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UIKit
import XCTest

@testable import Liaison

/// One rendering configuration: text size and appearance.
struct RenderConfig: CustomStringConvertible {
    let typeSize: DynamicTypeSize
    let scheme: ColorScheme

    static let all: [RenderConfig] = [
        .init(typeSize: .large, scheme: .light),
        .init(typeSize: .large, scheme: .dark),
        .init(typeSize: .accessibility5, scheme: .light),
        .init(typeSize: .accessibility5, scheme: .dark),
    ]

    var description: String {
        "\(typeSize == .accessibility5 ? "ax5" : "default")-\(scheme == .dark ? "dark" : "light")"
    }

    var contentSizeCategory: UIContentSizeCategory {
        typeSize == .accessibility5 ? .accessibilityExtraExtraExtraLarge : .large
    }
}

/// The result of an ImageRenderer pass: the image and where essential text landed.
struct RenderResult {
    let image: UIImage
    let frames: [String: CGRect]
    var size: CGSize { image.size }
}

@MainActor
enum RenderHarness {
    /// iPhone 17 Pro portrait width in points.
    static let width: CGFloat = 402

    /// Renders `view` with ImageRenderer at a fixed width and its ideal height,
    /// recording every `.layoutProbe` frame.
    static func render<V: View>(_ view: V, config: RenderConfig, width: CGFloat = width) -> RenderResult? {
        let recorder = LayoutProbeRecorder()
        let content = view
            .frame(width: width)
            .coordinateSpace(.named(LayoutProbeRecorder.space))
            .environment(\.layoutProbe, recorder)
            .environment(\.dynamicTypeSize, config.typeSize)
            .environment(\.colorScheme, config.scheme)
        let renderer = ImageRenderer(content: content)
        renderer.proposedSize = ProposedViewSize(width: width, height: nil)
        renderer.scale = 1
        guard let image = renderer.uiImage else { return nil }
        return RenderResult(image: image, frames: recorder.frames)
    }

    /// Fails for every probed frame that lies outside the rendered bounds (text
    /// that would have been clipped) or that collapsed to nothing.
    static func assertNoClipping(
        _ result: RenderResult, _ name: String, _ config: RenderConfig,
        file: StaticString = #filePath, line: UInt = #line
    ) {
        let bounds = CGRect(origin: .zero, size: result.size).insetBy(dx: -0.5, dy: -0.5)
        for (id, frame) in result.frames {
            XCTAssertTrue(
                bounds.contains(frame), "\(name) [\(config)]: \(id) at \(frame) leaves \(result.size)",
                file: file, line: line)
            XCTAssertGreaterThan(frame.width, 1, "\(name) [\(config)]: \(id) has no width", file: file, line: line)
            XCTAssertGreaterThan(frame.height, 1, "\(name) [\(config)]: \(id) has no height", file: file, line: line)
        }
    }

    /// Hosts `view` in a real window (for the accessibility tree and for
    /// snapshots that include system glass) at a width, sized to fit.
    static func host<V: View>(_ view: V, config: RenderConfig, width: CGFloat = width) -> (UIWindow, UIHostingController<AnyView>) {
        let root = AnyView(
            view
                .environment(\.dynamicTypeSize, config.typeSize)
                .environment(\.colorScheme, config.scheme))
        let host = UIHostingController(rootView: root)
        host.safeAreaRegions = []
        host.traitOverrides.preferredContentSizeCategory = config.contentSizeCategory
        host.overrideUserInterfaceStyle = config.scheme == .dark ? .dark : .light
        let fitted = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        let frame = CGRect(x: 0, y: 0, width: width, height: max(1, ceil(fitted.height)))
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: frame)
        window.frame = frame
        window.overrideUserInterfaceStyle = host.overrideUserInterfaceStyle
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = frame
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        return (window, host)
    }

    /// Lets SwiftUI finish a layout and render pass in the hosted window.
    static func settle(_ seconds: TimeInterval = 0.3) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    /// An image of `view` as the screen draws it (system glass included). The
    /// screen draws at most about a screenful at a time, so a tall page (AX5)
    /// is drawn in tiles and stitched.
    static func snapshot<V: View>(_ view: V, config: RenderConfig, width: CGFloat = width) -> UIImage {
        let (probe, host) = host(view, config: config, width: width)
        let total = probe.bounds.height
        probe.isHidden = true
        _ = host
        let tile: CGFloat = 800
        var tiles: [(CGFloat, UIImage)] = []
        var y: CGFloat = 0
        while y < total {
            let height = min(tile, total - y)
            let slice = view
                .frame(width: width)
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: width, height: total, alignment: .top)
                .offset(y: -y)
                .frame(width: width, height: height, alignment: .top)
                .clipped()
            let (window, _) = Self.host(slice, config: config, width: width)
            window.frame.size.height = height
            settle()
            let format = UIGraphicsImageRendererFormat()
            format.scale = 2
            let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
                _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            window.isHidden = true
            tiles.append((y, image))
            y += height
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        return UIGraphicsImageRenderer(size: CGSize(width: width, height: total), format: format).image { _ in
            for (offset, image) in tiles { image.draw(at: CGPoint(x: 0, y: offset)) }
        }
    }

    /// Distinct colours in a coarse sample of `image`: a blank render has one or two.
    static func distinctColors(_ image: UIImage) -> Int {
        let w = 40, h = max(1, Int(40 * image.size.height / max(image.size.width, 1)))
        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        guard let cg = image.cgImage,
            let ctx = CGContext(
                data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return 0 }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        var seen = Set<UInt32>()
        for i in stride(from: 0, to: pixels.count, by: 4) {
            seen.insert(UInt32(pixels[i]) << 16 | UInt32(pixels[i + 1]) << 8 | UInt32(pixels[i + 2]))
        }
        return seen.count
    }

    /// SwiftUI only builds its accessibility tree once an assistive client is
    /// attached. Tests act as that client the way KIF does: libAccessibility's
    /// automation switch (simulator test process only, never in the app).
    static func enableAccessibilityTree() {
        guard let lib = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW) else { return }
        typealias SetEnabled = @convention(c) (Bool) -> Void
        for name in ["_AXSSetAutomationEnabled", "_AXSApplicationAccessibilitySetEnabled"] {
            if let sym = dlsym(lib, name) { unsafeBitCast(sym, to: SetEnabled.self)(true) }
        }
    }

    /// Every accessibility element under `root`: identifier and label.
    static func accessibilityNodes(_ root: NSObject) -> [(id: String, label: String)] {
        var out: [(String, String)] = []
        var seen = Set<ObjectIdentifier>()
        func walk(_ node: NSObject, _ depth: Int) {
            guard depth < 60, seen.insert(ObjectIdentifier(node)).inserted else { return }
            // SwiftUI's nodes answer the selector without declaring the protocol.
            let idSelector = NSSelectorFromString("accessibilityIdentifier")
            let id = node.responds(to: idSelector) ? (node.value(forKey: "accessibilityIdentifier") as? String ?? "") : ""
            let label = node.accessibilityLabel ?? ""
            if !id.isEmpty || !label.isEmpty { out.append((id, label)) }
            if let elements = node.accessibilityElements as? [NSObject] {
                elements.forEach { walk($0, depth + 1) }
            } else {
                let count = node.accessibilityElementCount()
                if count != NSNotFound, count > 0 {
                    for i in 0..<count {
                        if let child = node.accessibilityElement(at: i) as? NSObject { walk(child, depth + 1) }
                    }
                }
            }
            if let view = node as? UIView { view.subviews.forEach { walk($0, depth + 1) } }
        }
        walk(root, 0)
        return out
    }
}
