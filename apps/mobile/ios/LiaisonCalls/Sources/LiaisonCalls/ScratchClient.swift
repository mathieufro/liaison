import Foundation

/// SPIKE: every state change goes to the scratch server as one JSON line
/// (`POST <scratch>/log`) and to the unified log as `LIAISON_CALLS <event> <json>`
/// (readable with `log stream --predicate 'eventMessage CONTAINS "LIAISON_CALLS"'`).
/// Lines logged before a scratch URL is known are kept and flushed once it is set.
public final class ScratchClient {
    public static let shared = ScratchClient()

    private let queue = DispatchQueue(label: "sh.liaison.calls.scratch")
    private var pending: [[String: Any]] = []
    private let session: URLSession
    private static let defaultsKey = "LiaisonCallsScratchURL"
    private let bootId = UUID().uuidString.prefix(8)
    private var seq = 0

    private init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 10
        config.waitsForConnectivity = false
        session = URLSession(configuration: config)
    }

    /// The scratch base URL (no trailing slash). Order: last one set (deep link,
    /// push payload, plugin, debug env) persisted in UserDefaults, then the
    /// Info.plist key `LiaisonCallsScratchURL` baked at build time.
    public var baseURL: String? {
        if let s = UserDefaults.standard.string(forKey: Self.defaultsKey), !s.isEmpty { return s }
        if let s = Bundle.main.object(forInfoDictionaryKey: Self.defaultsKey) as? String,
           s.hasPrefix("http") { return s }
        return nil
    }

    public func setBaseURL(_ raw: String) {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        guard s.hasPrefix("http") else { return }
        let changed = s != baseURL
        UserDefaults.standard.set(s, forKey: Self.defaultsKey)
        log("scratch_url_set", ["url": s, "changed": changed])
        flush()
    }

    // MARK: Logging

    public func log(_ event: String, _ data: [String: Any] = [:]) {
        let now = Date()
        queue.async {
            self.seq += 1
            var line = data
            line["event"] = event
            line["t"] = ISO8601DateFormatter.string(from: now, timeZone: TimeZone(identifier: "UTC")!, formatOptions: [.withInternetDateTime, .withFractionalSeconds])
            line["ms"] = Int(now.timeIntervalSince1970 * 1000)
            line["boot"] = String(self.bootId)
            line["seq"] = self.seq
            let json = (try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]))
                .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            NSLog("LIAISON_CALLS %@ %@", event, json)
            self.pending.append(line)
            self.flushLocked()
        }
    }

    public func flush() { queue.async { self.flushLocked() } }

    private func flushLocked() {
        guard let base = baseURL, !pending.isEmpty, let url = URL(string: base + "/log") else { return }
        let batch = pending
        pending.removeAll()
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["lines": batch])
        session.dataTask(with: req) { [weak self] _, resp, err in
            let ok = (resp as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false
            if !ok {
                NSLog("LIAISON_CALLS log_post_failed %@", err?.localizedDescription ?? "status")
                // Keep them for the next attempt, capped.
                self?.queue.async {
                    guard let self else { return }
                    self.pending = Array((batch + self.pending).suffix(500))
                }
            }
        }.resume()
    }

    // MARK: HTTP helpers

    public func postJSON(_ path: String, _ body: [String: Any], completion: ((Bool) -> Void)? = nil) {
        guard let base = baseURL, let url = URL(string: base + path) else { completion?(false); return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        session.dataTask(with: req) { _, resp, _ in
            completion?((resp as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false)
        }.resume()
    }

    public func getJSON(_ path: String, completion: @escaping ([String: Any]?) -> Void) {
        guard let base = baseURL, let url = URL(string: base + path) else { completion(nil); return }
        var req = URLRequest(url: url)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = 5
        session.dataTask(with: req) { data, resp, _ in
            guard let data, (resp as? HTTPURLResponse)?.statusCode == 200,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                completion(nil); return
            }
            completion(obj)
        }.resume()
    }

    public func upload(_ path: String, file: URL, contentType: String, completion: @escaping (Bool, Int) -> Void) {
        guard let base = baseURL, let url = URL(string: base + path) else { completion(false, 0); return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = 30
        session.uploadTask(with: req, fromFile: file) { _, resp, _ in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            completion((200..<300).contains(code), code)
        }.resume()
    }
}
