import Foundation
import WebKit

/// Serves the bundled customer PWA shell from an in-process origin,
/// `sjpricedesk://local/…`, so the whole app works offline on first launch.
/// This is the iOS counterpart of `shouldInterceptRequest` in the Android
/// wrapper (see android/app/src/main/java/.../MainActivity.java).
///
/// - The service worker (sw.js) is answered with 404, exactly like Android:
///   offline behaviour is provided by the bundled assets themselves, and a
///   stale cache would fight the live-first rules below.
/// - The shop profile and catalogue JSON are network-first against GitHub
///   Pages, falling back to the bundled copy when offline (mirrors sw.js),
///   so counter updates arrive without an app update.
/// - The Admin Desk is never part of this app; `/admin/` paths and sibling
///   files simply do not exist in the bundle and fail closed with 404.
final class LocalSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "sjpricedesk"
    static let host = "local"
    static let localHomeURL = "sjpricedesk://local/index.html"
    static let localOfflineURL = "sjpricedesk://local/offline.html"

    /// Paths that must stay fresh between app releases (served live-first).
    private static let liveFirstPaths = [
        "/shop-config.js",
        "/catalog/products.json",
        "/catalog/statutory-rates.json",
    ]
    private static let liveFirstPrefix = "/catalog/media/"
    private static let liveBase = "https://satyanarayanjewellery.github.io/shop"
    private static let liveTimeout: TimeInterval = 8

    private let session = URLSession(configuration: .ephemeral)
    private let lock = NSLock()
    private var active = [ObjectIdentifier: (task: WKURLSchemeTask, dataTask: URLSessionDataTask?)]()

    // MARK: - WKURLSchemeHandler

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            fail(urlSchemeTask, with: URLError(.badURL))
            return
        }
        let path = Self.cleanPath(for: url)

        // The bundled service worker must not take over this local origin.
        if path == "/sw.js" {
            respond(urlSchemeTask, statusCode: 404, mimeType: "text/plain", encoding: "utf-8", data: Data())
            return
        }

        if Self.isLiveFirst(path) {
            fetchLive(urlSchemeTask, path: path)
            return
        }

        serveBundled(urlSchemeTask, path: path)
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let identifier = ObjectIdentifier(urlSchemeTask)
        lock.lock()
        let entry = active.removeValue(forKey: identifier)
        lock.unlock()
        entry?.dataTask?.cancel()
    }

    // MARK: - Paths

    /// "/a/b/" -> "/a/b/index.html"; rejects any path traversal.
    private static func cleanPath(for url: URL) -> String {
        var path = url.path
        if path.isEmpty || path.hasSuffix("/") {
            path += "index.html"
        }
        for segment in path.split(separator: "/", omittingEmptySubsequences: false) {
            if segment == ".." { return "/404" }
        }
        return path
    }

    private static func isLiveFirst(_ path: String) -> Bool {
        liveFirstPaths.contains(path) || path.hasPrefix(liveFirstPrefix)
    }

    /// True when any path segment is "admin" — the private desk must never open.
    static func isAdminPath(_ url: URL) -> Bool {
        for segment in url.path.split(separator: "/", omittingEmptySubsequences: true) {
            if segment.lowercased() == "admin" { return true }
        }
        return false
    }

    // MARK: - Bundled copy

    private func bundledFileURL(for path: String) -> URL? {
        let root = (Bundle.main.resourcePath ?? "") + "/www"
        let clean = path.hasPrefix("/") ? String(path.dropFirst()) : path
        guard !clean.isEmpty, !clean.split(separator: "/").contains("..") else { return nil }
        let file = (root as NSString).appendingPathComponent(clean)
        return URL(fileURLWithPath: file)
    }

    private func serveBundled(_ task: WKURLSchemeTask, path: String) {
        guard let file = bundledFileURL(for: path),
              let data = try? Data(contentsOf: file) else {
            respond(task, statusCode: 404, mimeType: "text/plain", encoding: "utf-8", data: Data())
            return
        }
        let (mime, encoding) = Self.mimeType(for: path)
        respond(task, statusCode: 200, mimeType: mime, encoding: encoding, data: data)
    }

    // MARK: - Live-first network

    private func fetchLive(_ task: WKURLSchemeTask, path: String) {
        guard let url = URL(string: Self.liveBase + path) else {
            serveBundled(task, path: path)
            return
        }
        var request = URLRequest(url: url, timeoutInterval: Self.liveTimeout)
        request.httpMethod = "GET"
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")

        let identifier = ObjectIdentifier(task)
        lock.lock()
        active[identifier] = (task, nil)
        lock.unlock()

        let dataTask = session.dataTask(with: request) { [weak self] data, response, error in
            guard let self else { return }
            self.lock.lock()
            let entry = self.active.removeValue(forKey: identifier)
            self.lock.unlock()
            guard let entry else { return } // stopped by the web view
            let task = entry.task

            let http = response as? HTTPURLResponse
            if let error = error, (error as? URLError)?.code != .cancelled {
                NSLog("SJPriceDesk live-first fetch failed for %@: %@", path, error.localizedDescription)
            }
            if let http, http.statusCode == 200, let data {
                let (mime, encoding) = Self.mimeType(for: path)
                self.respond(task, statusCode: 200, mimeType: mime, encoding: encoding, data: data)
                return
            }
            // Offline or error: fall back to the copy bundled with the app.
            self.serveBundled(task, path: path)
        }

        lock.lock()
        if active[identifier] != nil {
            active[identifier] = (task, dataTask)
        }
        lock.unlock()
        dataTask.resume()
    }

    // MARK: - Responses

    private func respond(_ task: WKURLSchemeTask, statusCode: Int,
                         mimeType: String, encoding: String?, data: Data) {
        guard let url = task.request.url else {
            fail(task, with: URLError(.badURL))
            return
        }
        let headers = ["Content-Type": mimeType + (encoding.map { "; charset=\($0)" } ?? ""),
                       "Cache-Control": "no-store",
                       "Content-Length": String(data.count)]
        let response: URLResponse
        if let http = HTTPURLResponse(url: url, statusCode: statusCode,
                                      httpVersion: "HTTP/1.1",
                                      headerFields: headers) {
            response = http
        } else {
            response = URLResponse(url: url, mimeType: mimeType,
                                   expectedContentLength: data.count,
                                   textEncodingName: encoding)
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    private func fail(_ task: WKURLSchemeTask, with error: Error) {
        task.didFailWithError(error)
    }

    // MARK: - MIME types (mirrors the Android wrapper)

    private static func mimeType(for path: String) -> (mime: String, encoding: String?) {
        let lower = path.lowercased()
        let candidates: [(String, String, String?)] = [
            (".html", "text/html", "utf-8"),
            (".htm", "text/html", "utf-8"),
            (".js", "text/javascript", "utf-8"),
            (".css", "text/css", "utf-8"),
            (".json", "application/json", "utf-8"),
            (".webmanifest", "application/manifest+json", "utf-8"),
            (".svg", "image/svg+xml", "utf-8"),
            (".png", "image/png", nil),
            (".jpg", "image/jpeg", nil),
            (".jpeg", "image/jpeg", nil),
            (".webp", "image/webp", nil),
            (".ico", "image/x-icon", nil),
            (".gif", "image/gif", nil),
            (".mp4", "video/mp4", nil),
            (".webm", "video/webm", nil),
            (".woff", "font/woff", nil),
            (".woff2", "font/woff2", nil),
            (".txt", "text/plain", "utf-8"),
        ]
        for (ext, type, encoding) in candidates {
            if lower.hasSuffix(ext) { return (type, encoding) }
        }
        return ("application/octet-stream", nil)
    }
}
