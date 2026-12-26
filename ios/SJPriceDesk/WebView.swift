import SwiftUI
import UIKit
import WebKit

/// The customer storefront, hosted in a WKWebView.
///
/// Behaviour mirrors the Android wrapper:
/// - The bundled app shell (`sjpricedesk://local/`) is the default home.
/// - Any path with an `admin` segment is blocked with a toast — the private
///   desk can never open inside the customer app.
/// - The live GitHub Pages copy of the shop may load in-place (same as the
///   Android wrapper allows `satyanarayanjewellery.github.io/shop/…`).
/// - Everything else (socials, maps, partner sites, tel:, mailto:, sms:, …)
///   opens in the system browser or the right app, never trapped in the shell.
/// - A failed load of the local origin falls back to the bundled offline page.
struct WebView: UIViewRepresentable {
    @Binding var isLoading: Bool
    var onToast: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        configuration.applicationNameForUserAgent = "SJPriceDesk/\(version)"

        let handler = LocalSchemeHandler()
        configuration.setURLSchemeHandler(handler, forURLScheme: LocalSchemeHandler.scheme)
        context.coordinator.schemeHandler = handler

        let userContent = configuration.userContentController
        userContent.addUserScript(WKUserScript(source: NotificationBridge.shimJavaScript,
                                               injectionTime: .atDocumentStart,
                                               forMainFrameOnly: true))
        userContent.add(context.coordinator, name: NotificationBridge.messageHandlerName)

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 7.0 / 255.0, green: 5.0 / 255.0, blue: 6.0 / 255.0, alpha: 1)
        webView.allowsBackForwardNavigationGestures = true
        NotificationBridge.shared.webView = webView

        if let url = URL(string: LocalSchemeHandler.localHomeURL) {
            webView.load(URLRequest(url: url))
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject {
        // var, not let: assigning @Binding wrappedValue mutates the wrapper.
        private var parent: WebView
        var schemeHandler: LocalSchemeHandler?
        private var offlineFallbackShown = false

        init(_ parent: WebView) {
            self.parent = parent
        }

        private func setLoading(_ value: Bool) {
            // WKWebView delegate callbacks land on the main thread, but make the
            // contract explicit for SwiftUI's @Binding.
            if Thread.isMainThread {
                parent.isLoading = value
            } else {
                DispatchQueue.main.async { self.parent.isLoading = value }
            }
        }

        private func openExternal(_ url: URL) {
            let scheme = (url.scheme ?? "").lowercased()
            switch scheme {
            case "tel", "mailto", "sms", "https", "http":
                UIApplication.shared.open(url)
            default:
                // whatsapp:, itms-apps:, maps:, … — declared in Info.plist LSApplicationQueriesSchemes
                if UIApplication.shared.canOpenURL(url) {
                    UIApplication.shared.open(url)
                } else {
                    NSLog("SJPriceDesk: no app can open %@", url.absoluteString)
                }
            }
        }
    }
}

// MARK: - WKNavigationDelegate

extension WebView.Coordinator: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didStartProvisionalNavigation _: WKNavigation!) {
        setLoading(true)
    }

    func webView(_ webView: WKWebView, didFinish _: WKNavigation!) {
        setLoading(false)
        // Keep the JS permission snapshot fresh after every load.
        NotificationBridge.shared.syncPermission(into: webView)
    }

    func webView(_ webView: WKWebView, didFail _: WKNavigation!, withError error: Error) {
        handleLoadError(error, for: webView)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError error: Error) {
        handleLoadError(error, for: webView)
    }

    private func handleLoadError(_: Error, for webView: WKWebView) {
        setLoading(false)
        // Only the local origin has a bundled offline page to fall back to.
        guard let url = webView.url, url.scheme == LocalSchemeHandler.scheme else { return }
        guard !offlineFallbackShown else { return }
        offlineFallbackShown = true
        if let offline = URL(string: LocalSchemeHandler.localOfflineURL) {
            webView.load(URLRequest(url: offline))
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }

        // The Admin Desk is never reachable from this customer app.
        if LocalSchemeHandler.isAdminPath(url) {
            parent.onToast("The Admin Desk is not part of this customer app.")
            decisionHandler(.cancel)
            return
        }

        let scheme = (url.scheme ?? "").lowercased()

        // Our own bundled origin.
        if scheme == LocalSchemeHandler.scheme, url.host == LocalSchemeHandler.host {
            decisionHandler(.allow)
            return
        }

        // The live GitHub Pages copy of the shop (same policy as the Android wrapper).
        if (scheme == "https" || scheme == "http"),
           url.host == "satyanarayanjewellery.github.io",
           url.path.hasPrefix("/shop/") {
            decisionHandler(.allow)
            return
        }

        // Everything else belongs to the user's browser or another app.
        openExternal(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // Something this app cannot render (e.g. a PDF): hand it to the system.
        if !navigationResponse.canShowMIMEType, let url = navigationResponse.response.url {
            openExternal(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }
}

// MARK: - WKUIDelegate

extension WebView.Coordinator: WKUIDelegate {
    /// Never spawn shell windows; route the target into this web view or out to the system.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if LocalSchemeHandler.isAdminPath(url) {
            parent.onToast("The Admin Desk is not part of this customer app.")
            return nil
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == LocalSchemeHandler.scheme || (scheme == "https" || scheme == "http") {
            // Local and same-site links stay in the shell; anything else goes out.
            if scheme == LocalSchemeHandler.scheme
                || (url.host == "satyanarayanjewellery.github.io" && url.path.hasPrefix("/shop/")) {
                webView.load(URLRequest(url: url))
                return nil
            }
        }
        openExternal(url)
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        presentPanel(title: nil, message: message, actions: [("OK", .default, completionHandler)])
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        presentPanel(title: nil, message: message, actions: [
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

    private func presentPanel(title: String?, message: String,
                              actions: [(String, UIAlertAction.Style, () -> Void)]) {
        let controller = UIAlertController(title: title, message: message, preferredStyle: .alert)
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

// MARK: - WKScriptMessageHandler

extension WebView.Coordinator: WKScriptMessageHandler {
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.name == NotificationBridge.messageHandlerName else { return }
        guard let webView = message.webView else { return }
        NotificationBridge.shared.handle(message, into: webView)
    }
}
