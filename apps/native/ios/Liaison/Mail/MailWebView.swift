// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import WebKit
@preconcurrency import LiaisonCore

/// A message's HTML in a web view that runs no script and has no network of its own: an
/// ephemeral data store (nothing on disk), a Content-Security-Policy that allows images only
/// from the app's own two schemes, and ONE check on every request those schemes receive
/// (`MailResourcePolicy`, the core's `MailContent.resolve`, as Android's `MailWebClient`): a
/// remote image goes through the server's image proxy and only once the person allowed it, a
/// part comes only from this message's own files (opened when sealed), anything else is
/// refused. The `<img src>` rewrite only points quoted image sources at those schemes; it is
/// not the gate, so a sender writing the schemes by hand (CSS `url()`, `srcset`, `poster`, an
/// unquoted `src`) meets the same check. Links open in the system browser, never in here.
struct MailWebView: View {
    let html: String
    let imagesAllowed: Bool
    let attachments: [MailAttachmentItem]
    let service: MailService
    @State private var height: CGFloat = 80

    var body: some View {
        MailWebViewRepresentable(
            document: MailHTML.document(html, imagesAllowed: imagesAllowed, attachments: attachments),
            imagesAllowed: imagesAllowed, attachments: attachments, service: service, height: $height)
            .frame(height: height)
            .accessibilityIdentifier("mail.message.html")
    }
}

enum MailHTML {
    static let proxyScheme = "liaison-image"
    static let inlineScheme = "liaison-part"

    private static let imgSrc = try! NSRegularExpression(
        pattern: #"(<img\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2"#, options: [.caseInsensitive, .dotMatchesLineSeparators])

    /// The document the view loads: the policy, then the message with its images rewritten.
    static func document(_ html: String, imagesAllowed: Bool, attachments: [MailAttachmentItem]) -> String {
        let parts = attachments.map {
            LiaisonCore.MailAttachment(id: $0.id, filename: $0.filename, mimeType: $0.mimeType, sizeBytes: $0.sizeBytes, contentId: $0.contentId, inline: $0.inline)
        }
        let source = html as NSString
        var out = ""
        var last = 0
        for match in imgSrc.matches(in: html, range: NSRange(location: 0, length: source.length)) {
            out += source.substring(with: NSRange(location: last, length: match.range.location - last))
            let url = source.substring(with: match.range(at: 3))
            let replacement: String
            switch onEnum(of: MailContent.shared.resolve(url: url, imagesAllowed: imagesAllowed, attachments: parts)) {
            case .proxy(let p):
                let encoded = Data(p.url.utf8).base64EncodedString()
                    .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
                replacement = "\(proxyScheme)://image/\(encoded)"
            case .inline(let i): replacement = "\(inlineScheme)://part/\(i.fileId)"
            case .block: replacement = ""
            }
            let quote = source.substring(with: match.range(at: 2))
            out += source.substring(with: match.range(at: 1)) + quote + replacement + quote
            last = match.range.location + match.range.length
        }
        out += source.substring(from: last)
        let policy = "default-src 'none'; img-src \(proxyScheme): \(inlineScheme): data:; style-src 'unsafe-inline'; font-src 'none'"
        return """
            <!doctype html><html><head><meta charset="utf-8">\
            <meta http-equiv="Content-Security-Policy" content="\(policy)">\
            <meta name="viewport" content="width=device-width, initial-scale=1">\
            <style>body{font:-apple-system-body;margin:0;word-wrap:break-word;color-scheme:light dark}img{max-width:100%;height:auto}</style>\
            </head><body>\(out)</body></html>
            """
    }

    /// The proxied image's URL back from the rewritten one (`liaison-image://image/<b64url>`).
    static func proxied(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == proxyScheme, url.host?.lowercased() == "image" else { return nil }
        let path = url.path.dropFirst()
        guard !path.isEmpty, !path.contains("/") else { return nil }
        var b64 = path.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64 += "=" }
        return Data(base64Encoded: b64).flatMap { String(data: $0, encoding: .utf8) }
    }

    /// The part id of `liaison-part://part/<fileId>`.
    static func part(_ url: URL) -> String? {
        guard url.scheme?.lowercased() == inlineScheme, url.host?.lowercased() == "part" else { return nil }
        let path = url.path.dropFirst()
        guard !path.isEmpty, !path.contains("/") else { return nil }
        return String(path)
    }
}

/// What the web view may load (MSEC3-1): every request its two schemes receive is decided
/// here again, whatever in the HTML asked for it.
enum MailResourcePolicy {
    enum Load: Equatable {
        /// This https URL, through the server's image proxy.
        case proxy(String)
        /// This file of the message (opened when sealed).
        case part(String)
        case refuse
    }

    static func decide(_ url: URL, imagesAllowed: Bool, attachments: [MailAttachmentItem]) -> Load {
        if url.scheme?.lowercased() == MailHTML.proxyScheme {
            // The core's rule on the decoded URL: allowed images only, https only.
            guard let remote = MailHTML.proxied(url) else { return .refuse }
            switch onEnum(of: MailContent.shared.resolve(url: remote, imagesAllowed: imagesAllowed, attachments: [])) {
            case .proxy(let p): return .proxy(p.url)
            case .inline, .block: return .refuse
            }
        }
        if url.scheme?.lowercased() == MailHTML.inlineScheme {
            // This message's own files only, never another file the person can read.
            guard let id = MailHTML.part(url), attachments.contains(where: { $0.id == id }) else { return .refuse }
            return .part(id)
        }
        return .refuse
    }
}

/// The web view's configuration: no script, no storage, the app's two schemes answered by
/// `handler` (the only way anything reaches the page).
enum MailWebKit {
    @MainActor
    static func makeView(handler: MailResourceHandler) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.dataDetectorTypes = []
        config.setURLSchemeHandler(handler, forURLScheme: MailHTML.proxyScheme)
        config.setURLSchemeHandler(handler, forURLScheme: MailHTML.inlineScheme)
        return WKWebView(frame: .zero, configuration: config)
    }
}

private struct MailWebViewRepresentable: UIViewRepresentable {
    let document: String
    let imagesAllowed: Bool
    let attachments: [MailAttachmentItem]
    let service: MailService
    @Binding var height: CGFloat

    func makeCoordinator() -> Coordinator { Coordinator(height: $height) }

    func makeUIView(context: Context) -> WKWebView {
        let handler = MailResourceHandler(service: service, imagesAllowed: imagesAllowed, attachments: attachments)
        context.coordinator.handler = handler
        let view = MailWebKit.makeView(handler: handler)
        view.navigationDelegate = context.coordinator
        view.scrollView.isScrollEnabled = false
        view.isOpaque = false
        view.backgroundColor = .clear
        view.allowsLinkPreview = false
        context.coordinator.observe(view)
        view.loadHTMLString(document, baseURL: nil)
        context.coordinator.loaded = document
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        // The check follows the person's choice before the new document asks for anything.
        context.coordinator.handler?.imagesAllowed = imagesAllowed
        context.coordinator.handler?.attachments = attachments
        guard context.coordinator.loaded != document else { return }
        context.coordinator.loaded = document
        view.loadHTMLString(document, baseURL: nil)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.stop()
        view.stopLoading()
        view.loadHTMLString("", baseURL: nil)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        @Binding var height: CGFloat
        var loaded = ""
        var handler: MailResourceHandler?
        private var observation: NSKeyValueObservation?

        init(height: Binding<CGFloat>) { _height = height }

        func observe(_ view: WKWebView) {
            observation = view.scrollView.observe(\.contentSize, options: [.new]) { [weak self] _, change in
                guard let size = change.newValue else { return }
                Task { @MainActor in
                    guard let self, size.height > 0, abs(self.height - size.height) > 1 else { return }
                    self.height = size.height
                }
            }
        }

        func stop() { observation = nil }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            // The document itself loads; a tapped link goes to the system browser; nothing else.
            if action.navigationType == .other, action.request.url?.absoluteString == "about:blank" { return .allow }
            if action.navigationType == .linkActivated, let url = action.request.url, ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "") {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }
    }
}

/// Answers the web view's requests on the app's schemes, each one decided by
/// `MailResourcePolicy` first (the proxy for an allowed image, the message's own part, opened
/// when sealed; anything else refused without a call). The bytes stay in memory.
@MainActor
final class MailResourceHandler: NSObject, WKURLSchemeHandler {
    private let service: MailService
    var imagesAllowed: Bool
    var attachments: [MailAttachmentItem]
    private var stopped = Set<ObjectIdentifier>()

    init(service: MailService, imagesAllowed: Bool, attachments: [MailAttachmentItem]) {
        self.service = service
        self.imagesAllowed = imagesAllowed
        self.attachments = attachments
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let load = MailResourcePolicy.decide(url, imagesAllowed: imagesAllowed, attachments: attachments)
        if load == .refuse {
            task.didFailWithError(URLError(.resourceUnavailable))
            return
        }
        Task { @MainActor in
            var answer: (Data, String?)?
            switch load {
            case .proxy(let remote): answer = await service.proxiedImage(remote)
            // A view of the opened part's buffer (no copy): zeroed once WebKit lets it go.
            case .part(let fileId): answer = await service.inlinePart(fileId).map { ($0.0.data, $0.1) }
            case .refuse: answer = nil
            }
            guard !stopped.contains(id) else { return }
            guard let (data, type) = answer, type?.lowercased().hasPrefix("image/") ?? true else {
                task.didFailWithError(URLError(.resourceUnavailable))
                return
            }
            task.didReceive(URLResponse(url: url, mimeType: type ?? "image/png", expectedContentLength: data.count, textEncodingName: nil))
            task.didReceive(data)
            task.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        stopped.insert(ObjectIdentifier(task))
    }
}
