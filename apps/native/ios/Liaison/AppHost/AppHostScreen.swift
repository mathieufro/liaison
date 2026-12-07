// SPDX-License-Identifier: FSL-1.1-ALv2
import QuickLook
import SafariServices
import SwiftUI

/// The chrome around one add-on view: the native title (the tab label), back (the navigation
/// stack's), the frame, and the host's own states: loading, the error view with Retry (no
/// `ready` within 10 s), the missing-view notice, toasts, Quick Look for host-fetched files, and
/// the host-drawn approval dialog. [pool] gives each attempt a fresh web view and destroys it.
struct AppHostScreen: View {
    let controller: AppHostController
    let pool: AppHostPool
    /// A calm line above the frame (the app needs a newer Liaison, S30), or nil.
    var notice: LocalizedStringKey? = nil
    /// A slot panel (AddOnView.panel): the frame keeps the host card's side margins.
    var panel = false

    @State private var attempt = 0

    var body: some View {
        @Bindable var controller = controller
        ZStack {
            // The frame stays in the hierarchy while loading so its web view can start; it shows once ready.
            if controller.phase == .loading || controller.phase == .shown {
                AppHostFrameView(controller: controller, pool: pool)
                    .id(attempt)
                    // A slot panel keeps the side margins the web's host card gives it.
                    .padding(.horizontal, panel ? 16 : 0)
                    .opacity(controller.phase == .shown && !controller.empty ? 1 : 0)
                    .accessibilityHidden(controller.phase != .shown || controller.empty)
                    .accessibilityIdentifier("apphost-frame")
            }
            switch controller.phase {
            case .loading:
                ProgressView().accessibilityIdentifier("apphost-loading")
            case .shown:
                // The view drew nothing (a slot panel with nothing for this record): say so, calmly.
                if controller.empty {
                    EmptyState(
                        title: "native.appHost.emptyTitle", systemImage: "tray",
                        message: "native.appHost.emptyBody", id: "apphost-empty")
                }
            case .failed:
                ErrorState(
                    title: "native.appHost.loadFailedTitle", message: "native.appHost.loadFailedBody", id: "apphost-failed"
                ) {
                    controller.prepareRetry()
                    attempt += 1
                }
            case .missingExport:
                EmptyState(
                    title: "native.appHost.missingExportTitle", systemImage: "square.dashed",
                    message: "native.appHost.missingExportBody", id: "apphost-missing-export")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .top, spacing: 0) {
            if let notice { AddOnUpdateRow(text: notice).background(Color(uiColor: .secondarySystemBackground)) }
        }
        .background(Color(uiColor: .systemBackground))
        .navigationTitle(controller.frameTitle ?? controller.spec.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // The record's discussion the frame shows (a discussion anchor).
            if controller.discussion != nil {
                ToolbarItem(placement: .primaryAction) {
                    Button("native.discussion.open") { Task { await controller.openDiscussion() } }
                        .accessibilityIdentifier("apphost-discussion")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("apphost-screen")
        .modifier(AppHostDecisionAlert(controller: controller))
        .modifier(AppHostConfirmAlert(controller: controller))
        .toast($controller.toast)
        .quickLookPreview(Binding(get: { controller.preview }, set: { url in
            if url == nil { controller.previewClosed() }
        }))
        .sheet(item: $controller.externalPage) { page in
            AppHostSafariView(url: page.url).ignoresSafeArea()
        }
        .sheet(item: Binding(get: { controller.sharedFile }, set: { file in
            if file == nil { controller.sharedFileClosed() }
        })) { file in
            AppHostShareSheet(url: file.url) { controller.sharedFileClosed() }
                .presentationDetents([.medium, .large])
                .ignoresSafeArea()
        }
        .onAppear {
            // Back from a screen pushed over this one: the frame closed when it was covered.
            if controller.isClosed {
                controller.prepareRetry()
                attempt += 1
            }
        }
        .onDisappear { controller.close() }
    }
}

/// A page on a declared host, in an in-app Safari view: Liaison stays on screen, and a universal
/// link never hands the person to another app (ACS-4).
private struct AppHostSafariView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let configuration = SFSafariViewController.Configuration()
        configuration.entersReaderIfAvailable = false
        configuration.barCollapsingEnabled = true
        return SFSafariViewController(url: url, configuration: configuration)
    }

    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

/// A file the frame handed over, in the system share sheet (Save to Files, AirDrop, Mail...):
/// the person picks where it goes; its copy is deleted when the sheet closes.
private struct AppHostShareSheet: UIViewControllerRepresentable {
    let url: URL
    let done: () -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in done() }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// A frame's `confirm`: the host's own alert, which names the app that asks (web
/// app-frame.confirm.*); the frame's text is the message, Cancel is always there.
struct AppHostConfirmAlert: ViewModifier {
    let controller: AppHostController

    func body(content: Content) -> some View {
        let prompt = controller.confirmation
        content.alert(
            Text("app-frame.confirm.title"),
            isPresented: Binding(get: { controller.confirmation != nil }, set: { shown in
                if !shown { controller.answerConfirm(false) }
            }),
            presenting: prompt
        ) { prompt in
            Button("app-frame.confirm.cancel", role: .cancel) { controller.answerConfirm(false) }
                .accessibilityIdentifier("apphost-confirm-cancel")
            Button(role: prompt.destructive ? .destructive : nil) { controller.answerConfirm(true) } label: {
                if let label = prompt.confirmLabel { Text(verbatim: label) } else { Text("app-frame.confirm.ok") }
            }
            .accessibilityIdentifier("apphost-confirm-ok")
        } message: { prompt in
            Text(verbatim: AppHostConfirmText.message(prompt))
        }
    }
}

/// The confirm alert's text: the frame's question, then which app asks.
enum AppHostConfirmText {
    @MainActor
    static func message(_ prompt: HostConfirm) -> String {
        let asked = String(format: String(localized: "app-frame.confirm.askedBy"), prompt.app)
        return [prompt.message, asked].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
}

/// The host's own approve / deny confirm: the frame's button only asks, the person decides here.
/// A sheet the host draws (not a system alert, whose buttons cannot wait): Confirm stays inert
/// for the first half second after it appears (the core's gate also refuses an earlier tap),
/// and a tap carries the fingerprint of what the sheet shows. Dismissing it cancels.
struct AppHostDecisionAlert: ViewModifier {
    let controller: AppHostController

    func body(content: Content) -> some View {
        content.sheet(item: Binding(get: { controller.decision }, set: { next in
            if next == nil, let pending = controller.decision { pending.decide(false) }
        })) { pending in
            AppHostDecisionSheet(pending: pending, armDelayMs: controller.msUntilArmed)
                .presentationDetents([.medium, .large])
        }
    }
}

private struct AppHostDecisionSheet: View {
    let pending: PendingDecision
    let armDelayMs: Int64
    @State private var armed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(pending.approve ? "native.appHost.approveTitle" : "native.appHost.denyTitle")
                .font(.title3.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            ScrollView {
                Text(AppHostDecisionAlertText.message(pending))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("apphost-decision-message")
            }
            HStack(spacing: 12) {
                Spacer()
                Button("native.appHost.cancel", role: .cancel) { pending.decide(false) }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("apphost-decision-cancel")
                Button(pending.approve ? "native.appHost.approve" : "native.appHost.deny",
                       role: pending.approve ? nil : .destructive) { pending.decide(true) }
                    .buttonStyle(.borderedProminent)
                    .disabled(!armed)
                    .accessibilityIdentifier("apphost-decision-confirm")
            }
        }
        .padding(20)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("apphost-decision")
        .task {
            if armDelayMs > 0 { try? await Task.sleep(for: .milliseconds(armDelayMs)) }
            armed = true
        }
    }
}

/// The dialog's text: which app asks first (always on screen), then what is decided and the
/// request's own lines, already capped by the core ([ApprovalPrompt]).
enum AppHostDecisionAlertText {
    @MainActor
    static func message(_ pending: PendingDecision) -> String {
        let asked = String(format: String(localized: "native.appHost.decisionAskedBy"), pending.app)
        return ([asked, pending.title] + pending.lines).filter { !$0.isEmpty }.joined(separator: "\n")
    }
}

/// The web view of one attempt: taken fresh from the pool, started, and destroyed when it leaves.
struct AppHostFrameView: UIViewRepresentable {
    let controller: AppHostController
    let pool: AppHostPool

    final class Coordinator {
        var view: AppHostWebView?
        var pool: AppHostPool?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> AppHostViewHost {
        let view = pool.acquire()
        context.coordinator.view = view
        context.coordinator.pool = pool
        controller.setAppearance(AppHostAppearance(context.environment))
        controller.start(in: view)
        return AppHostViewHost(view.webView)
    }

    /// The system theme flipped or Dynamic Type changed: the frame follows, live.
    func updateUIView(_ host: AppHostViewHost, context: Context) {
        controller.setAppearance(AppHostAppearance(context.environment))
    }

    static func dismantleUIView(_ host: AppHostViewHost, coordinator: Coordinator) {
        if let view = coordinator.view { coordinator.pool?.release(view) }
        coordinator.view = nil
    }
}

/// How an add-on frame looks: the app's theme (`light` / `dark`, the frame stylesheet's
/// `data-theme`) and Dynamic Type as a factor of the default body size (`--liaison-font-scale`).
struct AppHostAppearance: Equatable {
    var theme: String?
    var fontScale: Double

    init(theme: String?, fontScale: Double) {
        self.theme = theme
        self.fontScale = fontScale
    }

    /// The appearance of the screen drawing the frame.
    init(_ environment: EnvironmentValues) {
        theme = environment.colorScheme == .dark ? "dark" : "light"
        fontScale = Self.scale(environment.dynamicTypeSize)
    }

    /// The body text size at [size] over its default size (1.0 at `.large`, ~2.8 at AX5).
    static func scale(_ size: DynamicTypeSize) -> Double {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
        let body = UIFontMetrics(forTextStyle: .body).scaledValue(for: 17, compatibleWith: traits)
        return (Double(body) / 17 * 100).rounded() / 100
    }
}

/// Holds the web view so SwiftUI never keeps it after the pool destroyed it.
final class AppHostViewHost: UIView {
    init(_ content: UIView) {
        super.init(frame: .zero)
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: leadingAnchor),
            content.trailingAnchor.constraint(equalTo: trailingAnchor),
            content.topAnchor.constraint(equalTo: topAnchor),
            content.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }
}
