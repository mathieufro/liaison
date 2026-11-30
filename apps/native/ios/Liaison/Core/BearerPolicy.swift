// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Where the session's bearer token may go: only to the server's own origin (scheme, host
/// and port all equal), never to a presigned storage URL, another host or a downgraded
/// scheme, and never along a redirect that leaves that origin.
enum BearerPolicy {
    /// `url` is on `origin` (`https://host[:port]`): same scheme, host and effective port.
    static func sameOrigin(_ url: URL, as origin: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(),
              let originScheme = origin.scheme?.lowercased(), let originHost = origin.host?.lowercased()
        else { return false }
        return scheme == originScheme && host == originHost && port(url) == port(origin)
    }

    private static func port(_ url: URL) -> Int? {
        if let port = url.port { return port }
        switch url.scheme?.lowercased() {
        case "https": return 443
        case "http": return 80
        default: return nil
        }
    }

    /// The request a redirect may follow: without `Authorization` when it leaves the
    /// origin of the request that carried it.
    static func redirected(_ request: URLRequest, from original: URL?) -> URLRequest {
        guard request.value(forHTTPHeaderField: "Authorization") != nil else { return request }
        if let original, let target = request.url, sameOrigin(target, as: original) { return request }
        var stripped = request
        stripped.setValue(nil, forHTTPHeaderField: "Authorization")
        return stripped
    }
}

/// A task delegate that applies `BearerPolicy.redirected` to every redirect.
final class BearerRedirectGuard: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(BearerPolicy.redirected(request, from: task.originalRequest?.url))
    }
}
