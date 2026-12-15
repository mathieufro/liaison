// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// LiaisonUI renders every component at the default text size and at AX5, in
/// light and dark, without clipping essential text, and every control carries
/// an accessibility identifier and a VoiceOver label from the catalog.
@MainActor
final class DesignKitTests: XCTestCase {
    struct Sample {
        let name: String
        let view: AnyView
        /// Probe ids that must be recorded (the essential text of the component).
        let probes: [String]
    }

    static let longTitle =
        "Replacement keyboard for the Lyon dealer order, second unit with the dead key row"

    static var samples: [Sample] {
        [
            Sample(
                name: "ListRow",
                view: AnyView(
                    ListRow(
                        id: "t.row", title: longTitle, subtitle: "The second key row still does not respond.",
                        isUnread: true, badgeCount: 12
                    ) {
                        Avatar(name: "Jonas Weber")
                    } accessory: {
                        Image(systemName: "chevron.right")
                    }),
                probes: ["t.row.title"]),
            Sample(
                name: "SectionHeader",
                view: AnyView(
                    SectionHeader(
                        title: DesignKitSamples.emptyTitle, id: "t.section",
                        actionTitle: DesignKitSamples.sectionAction, action: {})),
                probes: ["t.section.title"]),
            Sample(
                name: "EmptyState",
                view: AnyView(
                    EmptyState(
                        title: DesignKitSamples.emptyTitle, systemImage: "tray",
                        message: DesignKitSamples.emptyMessage, actionTitle: DesignKitSamples.emptyAction,
                        action: {}, id: "t.empty")),
                probes: ["t.empty.title"]),
            Sample(
                name: "ErrorState",
                view: AnyView(
                    ErrorState(
                        title: DesignKitSamples.errorTitle, message: DesignKitSamples.errorMessage, id: "t.error"
                    ) {}),
                probes: ["t.error.title"]),
            Sample(name: "OfflineBanner", view: AnyView(OfflineBanner(id: "t.offline")), probes: ["t.offline.text"]),
            Sample(
                name: "ApprovalCard",
                view: AnyView(
                    ApprovalCard(
                        id: "t.approval", title: longTitle,
                        summary: "Claire's agent wants to email the customer with the tracking number.",
                        rows: DesignKitSamples.payload, onApprove: {}, onDeny: {}, onEdit: {})),
                probes: ["t.approval.title", "t.approval.summary", "t.approval.row.to", "t.approval.row.subject"]),
            Sample(
                name: "ToolCallCard",
                view: AnyView(
                    ToolCallCard(
                        id: "t.tool", toolName: longTitle, state: .failed, input: #"{ "order": "R-2291" }"#,
                        result: "The carrier refused the address: postcode missing.", initiallyExpanded: true)),
                probes: ["t.tool.name", "t.tool.input", "t.tool.result"]),
            Sample(
                name: "ThinkingBlock",
                view: AnyView(ThinkingBlock(id: "t.thinking", text: DesignKitSamples.thinking, isStreaming: true)),
                probes: ["t.thinking.text"]),
            Sample(
                name: "Toast",
                view: AnyView(ToastView(message: ToastMessage(text: longTitle), id: "t.toast")),
                probes: ["t.toast.text"]),
            Sample(
                name: "ComposerBar",
                view: AnyView(
                    ComposerBar(
                        text: .constant("Thanks Jonas, the replacement ships Monday"), id: "t.composer",
                        canSend: true, onAttach: {}, onSend: {})),
                probes: ["t.composer.field"]),
        ]
    }

    // MARK: Layout

    func testComposerFieldKeepsMostOfTheWidthAtEverySize() throws {
        let composer = try XCTUnwrap(Self.samples.first { $0.name == "ComposerBar" })
        for config in RenderConfig.all {
            let result = try XCTUnwrap(RenderHarness.render(composer.view, config: config))
            let field = try XCTUnwrap(result.frames["t.composer.field"])
            XCTAssertGreaterThan(field.width, RenderHarness.width * 0.55, "[\(config)] the field is squeezed: \(field)")
        }
    }

    /// Typed text takes the box's full width above the actions, not a strip between them; an
    /// empty composer stays one row.
    func testTypedTextGetsTheFullWidthAndAnEmptyComposerStaysOneRow() throws {
        let config = RenderConfig(typeSize: .large, scheme: .light)
        let typed = try XCTUnwrap(RenderHarness.render(
            ComposerBar(text: .constant("Thanks Jonas, the replacement ships Monday"), id: "t.composer",
                        canSend: true, onAttach: {}, onSend: {}), config: config))
        let field = try XCTUnwrap(typed.frames["t.composer.field"])
        XCTAssertGreaterThan(field.width, RenderHarness.width - 60, "typed text is squeezed between the buttons: \(field)")
        let empty = try XCTUnwrap(RenderHarness.render(
            ComposerBar(text: .constant(""), id: "t.composer", canSend: false, onAttach: {}, onSend: {}), config: config))
        let emptyField = try XCTUnwrap(empty.frames["t.composer.field"])
        XCTAssertLessThan(emptyField.width, RenderHarness.width - 60, "an empty composer keeps its buttons beside the field")
        XCTAssertLessThan(empty.size.height, typed.size.height, "an empty composer is one row")
    }

    func testEveryComponentRendersWithoutClippingAtDefaultAndAX5InLightAndDark() throws {
        for sample in Self.samples {
            for config in RenderConfig.all {
                let result = try XCTUnwrap(
                    RenderHarness.render(sample.view, config: config), "\(sample.name) [\(config)] did not render")
                XCTAssertGreaterThan(result.size.height, 1, "\(sample.name) [\(config)] rendered empty")
                for probe in sample.probes {
                    XCTAssertNotNil(result.frames[probe], "\(sample.name) [\(config)]: probe \(probe) not recorded")
                }
                RenderHarness.assertNoClipping(result, sample.name, config)
            }
        }
    }

    func testEssentialTextWrapsAtAX5InsteadOfTruncating() throws {
        for sample in Self.samples where sample.name == "ListRow" || sample.name == "ApprovalCard" {
            let probe = try XCTUnwrap(sample.probes.first)
            let regular = try XCTUnwrap(RenderHarness.render(sample.view, config: RenderConfig.all[0]))
            let large = try XCTUnwrap(RenderHarness.render(sample.view, config: RenderConfig.all[2]))
            let small = try XCTUnwrap(regular.frames[probe])
            let big = try XCTUnwrap(large.frames[probe])
            // AX5 text is far larger: the same title takes several more lines, at most the row's width.
            XCTAssertGreaterThan(big.height, small.height * 2, "\(sample.name): \(probe) did not grow with Dynamic Type")
            XCTAssertLessThanOrEqual(big.width, RenderHarness.width + 0.5)
        }
    }

    func testComponentsFitANarrowScreen() throws {
        // iPhone SE / zoomed display width.
        for sample in Self.samples {
            let result = try XCTUnwrap(RenderHarness.render(sample.view, config: RenderConfig.all[2], width: 320))
            RenderHarness.assertNoClipping(result, "\(sample.name)@320", RenderConfig.all[2])
        }
    }

    // MARK: Accessibility

    func testControlsCarryIdentifiersAndCatalogLabels() throws {
        let gallery = VStack {
            DesignKitGallery(page: .foundations)
            DesignKitGallery(page: .agent)
        }
        RenderHarness.enableAccessibilityTree()
        for config in [RenderConfig.all[0], RenderConfig.all[3]] {
            let (window, host) = RenderHarness.host(gallery, config: config)
            RenderHarness.settle(1)
            let nodes = RenderHarness.accessibilityNodes(host.view)
            XCTAssertFalse(nodes.isEmpty, "[\(config)] the accessibility tree is empty")
            let byId = Dictionary(nodes.map { ($0.id, $0.label) }, uniquingKeysWith: { a, b in a.isEmpty ? b : a })
            let expected = [
                "gallery.row.unread", "gallery.row.agent", "gallery.row.read", "gallery.section.action",
                "gallery.avatar.agent", "gallery.avatar.person", "offline-banner", "toast.dismiss",
                "gallery.primary", "gallery.secondary", "empty-state.action", "error-state.retry",
                "gallery.approval.approve", "gallery.approval.edit", "gallery.approval.deny",
                "gallery.tool.done.toggle", "gallery.tool.failed.toggle", "gallery.thinking.live.toggle",
                "composer.attach", "composer.field", "composer.send",
            ]
            for id in expected {
                XCTAssertNotNil(byId[id], "[\(config)] no accessibility element with identifier \(id)")
                if let label = byId[id] {
                    XCTAssertFalse(label.isEmpty, "[\(config)] \(id) has no VoiceOver label")
                    XCTAssertFalse(label.contains("native."), "[\(config)] \(id) reads a raw key: \(label)")
                }
            }
            XCTAssertEqual(byId["composer.send"], String(localized: "native.kit.send"))
            XCTAssertEqual(byId["composer.attach"], String(localized: "native.kit.attach"))
            XCTAssertEqual(byId["composer.field"], String(localized: "native.kit.composerPlaceholder"))
            XCTAssertEqual(byId["toast.dismiss"], String(localized: "native.kit.dismiss"))
            XCTAssertEqual(byId["gallery.avatar.agent"], LiaisonStrings.agentAvatarLabel("Lucas Pereira"))
            let unreadRow = try XCTUnwrap(byId["gallery.row.unread"])
            XCTAssertTrue(unreadRow.contains(String(localized: "native.kit.unread")), unreadRow)
            XCTAssertTrue(unreadRow.contains(LiaisonStrings.badgeCount(3)), unreadRow)
            window.isHidden = true
        }
    }

    // MARK: Copy and pieces

    func testKitCopyResolvesFromTheGeneratedCatalog() {
        let keys = [
            "native.kit.unread", "native.kit.offline", "native.kit.retry", "native.kit.approve", "native.kit.deny",
            "native.kit.edit", "native.kit.denyConfirmTitle", "native.kit.denyConfirmMessage", "native.kit.cancel",
            "native.kit.toolRunning", "native.kit.toolSucceeded", "native.kit.toolFailed", "native.kit.toolInput",
            "native.kit.toolResult", "native.kit.showDetails", "native.kit.hideDetails", "native.kit.thinking",
            "native.kit.reasoning", "native.kit.agentBadge", "native.kit.dismiss",
            "native.kit.composerPlaceholder", "native.kit.send", "native.kit.attach",
        ]
        for key in keys {
            let value = NSLocalizedString(key, comment: "")
            XCTAssertNotEqual(value, key, "\(key) is missing from Localizable.xcstrings")
            XCTAssertFalse(value.isEmpty, key)
        }
        XCTAssertEqual(LiaisonStrings.badgeCount(1), "1 new item")
        XCTAssertEqual(LiaisonStrings.badgeCount(4), "4 new items")
        XCTAssertEqual(LiaisonStrings.agentAvatarLabel("Claire's agent"), "Claire's agent, agent")
    }

    func testAvatarInitials() {
        XCTAssertEqual(Avatar.initials(for: "Claire Martin"), "CM")
        XCTAssertEqual(Avatar.initials(for: "Jean-Luc Picard Dupont"), "JD")
        XCTAssertEqual(Avatar.initials(for: "margot"), "M")
        XCTAssertEqual(Avatar.initials(for: "  "), "")
        // Punctuation is never an initial (a scheduled job's requester name).
        XCTAssertEqual(Avatar.initials(for: "Scheduled job (Invoicing)"), "SI")
        XCTAssertEqual(Avatar.initials(for: "Ada (-)"), "A")
    }

    /// A selected row is filled with the accent (iPad sidebar): the initials disc stays visible on it,
    /// light and dark (before, a bare accent wash with accent initials vanished into the selection).
    func testAvatarStaysVisibleOnTheAccentSelection() {
        for scheme in [ColorScheme.light, .dark] {
            let view = Avatar(name: "Personal agent", baseSize: 40)
                .padding(8)
                .background(LiaisonColor.accent)
            guard let result = RenderHarness.render(view, config: .init(typeSize: .large, scheme: scheme), width: 56)
            else { return XCTFail("render failed [\(scheme)]") }
            XCTAssertGreaterThan(
                RenderHarness.distinctColors(result.image), 3, "the avatar disappears on the selection [\(scheme)]")
        }
    }

    /// D33: the colour roles come from the shared core (BrandColoursWebParityTest holds the core to
    /// theme.css): status tones per theme, person discs by seed, app squares by app id.
    func testColourRolesResolveToTheCoreValues() {
        func hex(_ color: Color, _ style: UIUserInterfaceStyle) -> String {
            let resolved = UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
            return String(format: "#%02x%02x%02x", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
        }
        XCTAssertEqual(hex(LiaisonColor.success, .light), "#1f9d55")
        XCTAssertEqual(hex(LiaisonColor.success, .dark), "#3dbf70")
        XCTAssertEqual(hex(LiaisonColor.danger, .light), "#c93236")
        XCTAssertEqual(hex(LiaisonColor.person("Claire Martin"), .light), BrandColours.shared.personAvatar(seed: "Claire Martin"))
        XCTAssertEqual(hex(LiaisonColor.appSquare("tickets"), .dark), BrandColours.shared.appSquare(appId: "tickets"))
        XCTAssertEqual(hex(LiaisonColor.ticketStatus("open")!, .light), "#059669")
        XCTAssertEqual(hex(LiaisonColor.ticketStatus("open")!, .dark), "#34d399")
        XCTAssertNil(LiaisonColor.ticketPriority("normal"), "a normal priority stays neutral")
        XCTAssertNotNil(LiaisonColor.ticketPriority("urgent"))
    }

    func testAccentMatchesTheWebThemeTokens() {
        func hex(_ color: Color, _ style: UIUserInterfaceStyle) -> UInt32 {
            let resolved = UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
            return UInt32((r * 255).rounded()) << 16 | UInt32((g * 255).rounded()) << 8 | UInt32((b * 255).rounded())
        }
        // apps/web/src/styles/theme.css --color-accent / --color-accent-foreground.
        XCTAssertEqual(hex(LiaisonColor.accent, .light), 0x4A5468)
        XCTAssertEqual(hex(LiaisonColor.accent, .dark), 0xB0B8C8)
        XCTAssertEqual(hex(LiaisonColor.onAccent, .light), 0xFFFFFF)
        XCTAssertEqual(hex(LiaisonColor.onAccent, .dark), 0x16161A)
    }

    // MARK: Evidence

    /// Renders the two gallery pages in all four configurations. With
    /// LIAISON_KIT_SNAPSHOT_DIR set (TEST_RUNNER_LIAISON_KIT_SNAPSHOT_DIR on the
    /// xcodebuild line) it writes them as PNGs for review.
    func testGallerySnapshots() throws {
        let dir = ProcessInfo.processInfo.environment["LIAISON_KIT_SNAPSHOT_DIR"]
        for page in [DesignKitGallery.Page.foundations, .agent] {
            for config in RenderConfig.all {
                let image = RenderHarness.snapshot(DesignKitGallery(page: page), config: config)
                XCTAssertGreaterThan(
                    RenderHarness.distinctColors(image), 20, "\(page) [\(config)] snapshot looks blank")
                let png = try XCTUnwrap(image.pngData())
                if let dir {
                    let url = URL(fileURLWithPath: dir).appendingPathComponent("gallery-\(page)-\(config).png")
                    try png.write(to: url)
                }
            }
        }
    }
}
