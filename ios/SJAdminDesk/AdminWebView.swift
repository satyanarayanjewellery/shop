import SwiftUI
import UIKit
import WebKit

/// The Admin Desk PWA, hosted live from GitHub Pages on every launch —
/// nothing is bundled into this app. This mirrors the Android admin wrapper:
/// the desk changes weekly (billing rules, inventory tools, statutory
/// editors), and shipping a new app build per PWA edit would be wasteful.
/// The Admin PWA therefore requires connectivity; WKWebView runs no service
/// workers, so there is no offline mode here (for offline Admin use, install
/// the Admin PWA from Safari instead). A failed main-frame load shows a
/// branded "couldn't reach the showroom" page, exactly like the Android build.
///
/// Navigation policy mirrors Android: the shell stays confined to the shop's
/// own GitHub Pages origin (`/shop/`, which is where the Admin Desk and all
/// of its assets and data live); everything else — WhatsApp, maps, the
/// GitHub token portal, socials — opens in Safari or the right app. Unlike
/// the customer app, `/admin/` paths are of course allowed here.
struct AdminWebView: UIViewRepresentable {
    @Binding var isLoading: Bool

    private static let adminHome = "https://satyanarayanjewellery.github.io/shop/admin/"
    private static let liveHost = "satyanarayanjewellery.github.io"
    private static let liveBasePath = "/shop/"

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        configuration.applicationNameForUserAgent = "SJAdminDesk/\(version)"

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 7.0 / 255.0, green: 5.0 / 255.0, blue: 6.0 / 255.0, alpha: 1)
        webView.allowsBackForwardNavigationGestures = true

        if let url = URL(string: AdminWebView.adminHome) {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject {
        // var, not let: assigning @Binding wrappedValue mutates the wrapper.
        private var parent: AdminWebView

        init(_ parent: AdminWebView) {
            self.parent = parent
        }

        private func setLoading(_ value: Bool) {
            if Thread.isMainThread {
                parent.isLoading = value
            } else {
                DispatchQueue.main.async { self.parent.isLoading = value }
            }
        }

        private func isLiveDesk(_ url: URL) -> Bool {
            let scheme = (url.scheme ?? "").lowercased()
            return (scheme == "https" || scheme == "http")
                && url.host == AdminWebView.liveHost
                && url.path.hasPrefix(AdminWebView.liveBasePath)
        }

        private func openExternal(_ url: URL) {
            let scheme = (url.scheme ?? "").lowercased()
            switch scheme {
            case "tel", "mailto", "sms", "https", "http":
                UIApplication.shared.open(url)
            default:
                if UIApplication.shared.canOpenURL(url) {
                    UIApplication.shared.open(url)
                } else {
                    NSLog("SJAdminDesk: no app can open %@", url.absoluteString)
                }
            }
        }

        /// Branded stand-in shown when the desk cannot be reached, mirroring
        /// the Android wrapper's showConnectionError().
        private static let connectionErrorPage = """
        <!doctype html><meta name='viewport' content='width=device-width,initial-scale=1'>
        <body style='margin:0;min-height:100vh;display:flex;align-items:center;\
        justify-content:center;text-align:center;padding:24px;\
        background:#090607;color:#E5C55B;font-family:system-ui,-apple-system,sans-serif'>
        <div><h2 style='margin:0 0 8px;font-weight:600'>SJ Admin Desk</h2>
        <p style='margin:0;color:#cfc6b8;line-height:1.5'>Couldn't reach the showroom. \
        Check your internet connection and reopen the app.</p></div></body>
        """

        fileprivate func showConnectionError(_ webView: WKWebView) {
            webView.loadHTMLString(Self.connectionErrorPage, baseURL: URL(string: AdminWebView.adminHome))
        }
    }
}

// MARK: - WKNavigationDelegate

extension AdminWebView.Coordinator: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didStartProvisionalNavigation _: WKNavigation!) {
        setLoading(true)
    }

    func webView(_ webView: WKWebView, didFinish _: WKNavigation!) {
        setLoading(false)
    }

    func webView(_ webView: WKWebView, didFail _: WKNavigation!, withError _: Error) {
        // Main-frame failures only: subresource errors never replace the page.
        setLoading(false)
        showConnectionError(webView)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError _: Error) {
        setLoading(false)
        showConnectionError(webView)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        // Confined to the shop's own GitHub Pages origin (the Admin Desk, its
        // assets and its data live under /shop/). Everything else goes out.
        if isLiveDesk(url) {
            decisionHandler(.allow)
            return
        }
        openExternal(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // Something this app cannot render (e.g. a PDF invoice): hand it to the system.
        if !navigationResponse.canShowMIMEType, let url = navigationResponse.response.url {
            openExternal(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }
}

// MARK: - WKUIDelegate

extension AdminWebView.Coordinator: WKUIDelegate {
    /// Never spawn shell windows; route the target into this web view or out to the system.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if isLiveDesk(url) {
            webView.load(URLRequest(url: url))
            return nil
        }
        openExternal(url)
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        presentPanel(message: message, actions: [("OK", .default, completionHandler)])
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        presentPanel(message: message, actions: [
            ("Cancel", .cancel, { completionHandler(false) }),
            ("OK", .default, { completionHandler(true) }),
        ])
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let controller = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        controller.addTextField { $0.text = defaultText }
        controller.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        controller.addAction(UIAlertAction(title: "OK", style: .default) { [weak controller] _ in
            completionHandler(controller?.textFields?.first?.text)
        })
        if !presentAlert(controller) {
            completionHandler(nil)
        }
    }

    private func presentPanel(message: String,
                              actions: [(String, UIAlertAction.Style, () -> Void)]) {
        let controller = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        for (label, style, handler) in actions {
            controller.addAction(UIAlertAction(title: label, style: style) { _ in handler() })
        }
        if !presentAlert(controller) {
            // No window to present in (rare): never leave the page's JS promise hanging.
            actions.last?.2()
        }
    }

    private func presentAlert(_ controller: UIAlertController) -> Bool {
        guard let presenter = Self.topViewController() else {
            return false
        }
        controller.view.tintColor = UIColor(red: 0.898, green: 0.773, blue: 0.357, alpha: 1) // #E5C55B
        presenter.present(controller, animated: true)
        return true
    }

    private static func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        let window = scene?.windows.first { $0.isKeyWindow } ?? scene?.windows.first
        var controller = window?.rootViewController
        while let presented = controller?.presentedViewController {
            controller = presented
        }
        return controller
    }
}
