// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import WebKit
@preconcurrency import LiaisonCore

/// The user docs the server ships (tab:kernel:help), read and searched by the core
/// (`HelpDocsClient`, `HelpDocs.search`, the same as Android). No link to the product's site
/// on iOS (it sells workspaces, guideline 3.1.1): no "Open in browser" here.
@MainActor @Observable
final class HelpModel {
    private let client: HelpDocsClient?
    /// The server whose docs these are (links resolve against it).
    let origin: String?
    private(set) var index: HelpDocsIndex?
    private(set) var failed = false
    var query = ""

    init(origin: String?, client: HelpDocsClient? = nil) {
        self.origin = origin
        self.client = client ?? origin.map { HelpDocsClient(origin: $0) }
    }

    #if DEBUG
    /// Test seam: a model whose index is already read.
    init(index: HelpDocsIndex) {
        origin = nil
        client = nil
        self.index = index
    }
    #endif

    var hits: [HelpSearchHit] {
        guard let index, !query.trimmingCharacters(in: .whitespaces).isEmpty else { return [] }
        return HelpDocs.shared.search(index: index, query: query, limit: 20)
    }

    func load() async {
        guard let client else {
            failed = true
            return
        }
        failed = false
        do {
            index = try await client.index()
        } catch {
            failed = true
        }
    }

    func page(_ url: String) async -> HelpDocsPage? {
        try? await client?.page(url: url)
    }
}

struct HelpScreen: View {
    let model: AppModel
    @State private var help: HelpModel?

    var body: some View {
        Group {
            if let help { HelpIndexView(help: help) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.help.title"))
        .task(id: model.current?.origin) {
            let made = HelpModel(origin: model.current?.origin)
            help = made
            await made.load()
        }
    }
}

struct HelpIndexView: View {
    @Bindable var help: HelpModel

    var body: some View {
        List {
            if let index = help.index {
                if help.query.trimmingCharacters(in: .whitespaces).isEmpty {
                    Section {
                        NavigationLink { HelpPageScreen(help: help, target: HelpTarget(url: "", anchor: "")) } label: {
                            Text(verbatim: index.landing.title)
                        }
                        .accessibilityIdentifier("help.landing")
                    }
                    ForEach(index.sections, id: \.title) { section in
                        Section(section.title) {
                            ForEach(section.pages, id: \.url) { page in
                                NavigationLink { HelpPageScreen(help: help, target: HelpTarget(url: page.url, anchor: "")) } label: {
                                    Text(verbatim: page.title)
                                }
                                .accessibilityIdentifier("help.page.\(page.url)")
                            }
                        }
                    }
                } else if help.hits.isEmpty {
                    Text(verbatim: String(format: String(localized: "kernel.help.noResults"), help.query))
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("help.noResults")
                } else {
                    ForEach(Array(help.hits.enumerated()), id: \.offset) { i, hit in
                        NavigationLink {
                            HelpPageScreen(help: help, target: HelpTarget(url: hit.entry.url, anchor: hit.heading?.id ?? ""))
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: hit.heading?.text ?? hit.entry.title).font(.body)
                                Text(verbatim: hit.heading != nil ? hit.entry.title : hit.entry.section)
                                    .font(.footnote).foregroundStyle(.secondary)
                                if let snippet = hit.snippet {
                                    Text(verbatim: snippet).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                                }
                            }
                        }
                        .accessibilityIdentifier("help.hit.\(i)")
                    }
                }
            } else if help.failed {
                ErrorState(title: "kernel.help.loadFailed", id: "help.failed") { Task { await help.load() } }
            }
        }
        .overlay {
            if help.index == nil && !help.failed {
                ProgressView("kernel.help.loading").accessibilityIdentifier("help.loading")
            }
        }
        .searchable(text: $help.query, prompt: Text("kernel.help.searchPlaceholder"))
        .accessibilityIdentifier("help.screen")
    }
}

/// One docs page: its HTML in a web view that runs no script; a docs link opens the next page
/// here, another link opens in the system browser (never one to the product's site).
struct HelpPageScreen: View {
    let help: HelpModel
    let target: HelpTarget
    @State private var page: HelpDocsPage?
    @State private var failed = false
    @State private var next: HelpTarget?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            if let page {
                HelpWebView(document: HelpDocs.shared.documentHtml(page: page), base: help.origin.flatMap(URL.init(string:)), anchor: target.anchor) { url in
                    open(url)
                }
                .ignoresSafeArea(edges: .bottom)
            } else if failed {
                ErrorState(title: "kernel.help.loadFailed", id: "help.page.failed") { Task { await load() } }
            } else {
                ProgressView("kernel.help.loading")
            }
        }
        .navigationTitle(Text(verbatim: page?.title ?? ""))
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $next) { t in HelpPageScreen(help: help, target: t) }
        .accessibilityIdentifier("help.page")
        .task { if page == nil { await load() } }
    }

    private func load() async {
        failed = false
        page = await help.page(target.url)
        failed = page == nil
    }

    private func open(_ url: URL) {
        if let t = HelpPageScreen.docsTarget(url, origin: help.origin) {
            next = t
            return
        }
        if HelpDocs.shared.isProductSite(href: url.absoluteString) { return }
        if url.scheme == "https" || url.scheme == "http" || url.scheme == "mailto" { openURL(url) }
    }

    /// The docs page a tapped link names: a `/help/...` link of this server, else nil.
    static func docsTarget(_ url: URL, origin: String?) -> HelpTarget? {
        guard let origin, let base = URL(string: origin), url.host?.lowercased() == base.host?.lowercased(),
              url.scheme == base.scheme else { return nil }
        let path = url.path.isEmpty ? "/" : url.path
        return HelpDocs.shared.targetOf(href: path + (url.fragment.map { "#\($0)" } ?? ""))
    }
}

extension HelpTarget: @retroactive Identifiable {
    public var id: String { url + "#" + anchor }
}

/// The page's document in a WKWebView with JavaScript off and nothing kept on disk; every
/// link tap goes to [onLink], the view itself never navigates.
struct HelpWebView: UIViewRepresentable {
    let document: String
    /// The server's origin: relative links and images resolve against it.
    let base: URL?
    let anchor: String
    let onLink: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onLink: onLink, base: base, anchor: anchor) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.accessibilityIdentifier = "help.page.html"
        view.loadHTMLString(document, baseURL: base)
        context.coordinator.loaded = document
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.onLink = onLink
        if context.coordinator.loaded != document {
            context.coordinator.loaded = document
            view.loadHTMLString(document, baseURL: base)
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        var onLink: (URL) -> Void
        var loaded: String?
        let base: URL?
        let anchor: String

        init(onLink: @escaping (URL) -> Void, base: URL?, anchor: String) {
            self.onLink = onLink
            self.base = base
            self.anchor = anchor
        }

        /// The heading the link or search hit named, once the page is drawn (the app's own
        /// script; the page's scripts stay off).
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard !anchor.isEmpty, let data = try? JSONSerialization.data(withJSONObject: [anchor]),
                  let list = String(data: data, encoding: .utf8) else { return }
            webView.evaluateJavaScript("var e=document.getElementById(\(list)[0]);if(e){e.scrollIntoView();}")
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            if action.navigationType == .linkActivated, let url = action.request.url {
                // A same-page anchor scrolls in place; anything else is the screen's to open.
                if url.fragment != nil, let base, url.absoluteString.hasPrefix(base.absoluteString + "#") || url.absoluteString.hasPrefix(base.absoluteString + "/#") {
                    decisionHandler(.allow)
                    return
                }
                onLink(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(action.navigationType == .other ? .allow : .cancel)
        }
    }
}

/// gate:route-not-found (web RouteNotFound): a link no page answers here.
struct RouteNotFoundScreen: View {
    let model: AppModel

    var body: some View {
        ContentUnavailableView {
            Label("kernel.shellUi.routeNotFound", systemImage: "questionmark.folder")
        } description: {
            Text("kernel.shellUi.routeNotFoundDetail")
        } actions: {
            PrimaryButton(title: "kernel.shellUi.routeNotFoundHome", id: "route-not-found-home") {
                model.selectedTab = .home
            }
        }
        .accessibilityElement(children: .contain)
        .navigationBarTitleDisplayMode(.inline)
        .accessibilityIdentifier("route-not-found")
    }
}
