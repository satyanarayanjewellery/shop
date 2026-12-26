import Foundation
import UserNotifications
import WebKit

/// Native price-alert notifications for the customer web shell, mirroring
/// `MainActivity.NotificationBridge` on Android.
///
/// The WKWebView has no `Notification` API, and `app.js` looks for
/// `window.SJNative` before falling back to the browser API. Because
/// script messages are asynchronous, the synchronous `permission()` call is
/// satisfied by a snapshot (`window.__SJNativePermission`) that this bridge
/// keeps up to date: on every page load, when the app returns to the
/// foreground, and after every permission change.
///
/// The JS contract (consumed by `nativeNotifier()` in app.js):
///   window.SJNative.permission()        -> 'granted' | 'denied' | 'default'
///   window.SJNative.requestPermission() -> void (async result)
///   window.SJNative.showPriceAlert(title, body, tag) -> Bool
/// plus a `sj-native-notify-permission` CustomEvent whose detail is the new
/// permission state, exactly like the Android `evaluateJavascript(...)` call.
final class NotificationBridge: NSObject {
    static let shared = NotificationBridge()

    static let messageHandlerName = "SJNative"

    /// Runs at document start, before app.js asks for `window.SJNative`.
    static let shimJavaScript = """
    (function () {
      if (window.SJNative) { return; }
      window.__SJNativePermission = 'default';
      window.SJNative = {
        permission: function () { return window.__SJNativePermission || 'default'; },
        requestPermission: function () {
          try { window.webkit.messageHandlers.SJNative.postMessage({ command: 'requestPermission' }); } catch (e) { }
        },
        showPriceAlert: function (title, body, tag) {
          try {
            window.webkit.messageHandlers.SJNative.postMessage({
              command: 'showPriceAlert',
              title: title == null ? '' : String(title),
              body: body == null ? '' : String(body),
              tag: tag == null ? '' : String(tag)
            });
            return true;
          } catch (e) { return false; }
        }
      };
    })();
    """

    /// Only used for the permission snapshot and the permission-change event;
    /// views register here so callbacks can reach the live web view.
    weak var webView: WKWebView?

    override private init() {
        super.init()
    }

    func install() {
        UNUserNotificationCenter.current().delegate = self
    }

    // MARK: - Commands from the web app

    /// Handle one message posted to the `SJNative` message handler.
    /// Ignored unless the page is our bundled origin (mirrors Android's isLocalPage).
    func handle(_ message: WKScriptMessage, into webView: WKWebView) {
        guard isLocal(webView),
              let body = message.body as? [String: Any],
              let command = body["command"] as? String else { return }

        switch command {
        case "requestPermission":
            requestPermission { state in
                self.dispatchPermission(state, into: webView)
            }
        case "showPriceAlert":
            showPriceAlert(
                title: body["title"] as? String ?? "",
                body: body["body"] as? String ?? "",
                tag: body["tag"] as? String ?? ""
            )
        default:
            break
        }
    }

    private func isLocal(_ webView: WKWebView) -> Bool {
        guard let url = webView.url else { return false }
        return url.scheme == LocalSchemeHandler.scheme && url.host == LocalSchemeHandler.host
    }

    // MARK: - Permission state

    /// 'granted', 'denied' or 'default' (never asked) — the same vocabulary the JS expects.
    private func currentPermission() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            return "granted"
        case .denied:
            return "denied"
        case .notDetermined:
            return "default"
        @unknown default:
            return "default"
        }
    }

    private func requestPermission(completion: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
            Task {
                let state = await self.currentPermission()
                await MainActor.run { completion(state) }
            }
        }
    }

    /// Push the current permission into the page (used on load and on foreground).
    func syncPermission(into webView: WKWebView? = nil) {
        let target = webView ?? self.webView
        Task {
            let state = await self.currentPermission()
            await MainActor.run {
                guard let target else { return }
                target.evaluateJavaScript("window.__SJNativePermission='\(state)';", completionHandler: nil)
            }
        }
    }

    /// Update the snapshot and fire `sj-native-notify-permission`, like Android does.
    private func dispatchPermission(_ state: String, into webView: WKWebView) {
        let script = "window.__SJNativePermission='\(state)';"
            + "window.dispatchEvent(new CustomEvent('sj-native-notify-permission',{detail:'\(state)'}));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    // MARK: - Posting

    private func showPriceAlert(title: String, body: String, tag: String) {
        Task {
            let state = await self.currentPermission()
            guard state == "granted" else { return }

            let content = UNMutableNotificationContent()
            content.title = title.isEmpty ? "Price alert" : title
            content.body = body
            content.sound = .default

            // Same identifier per metal: a newer alert replaces the previous one.
            var identifier = tag.isEmpty ? "price-alert" : tag
            if identifier.count > 64 { identifier = String(identifier.prefix(64)) }

            do {
                try await UNUserNotificationCenter.current().add(
                    UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
            } catch {
                NSLog("SJPriceDesk could not post price alert: %@", error.localizedDescription)
            }
        }
    }
}

// MARK: - UNUserNotificationCenterDelegate

extension NotificationBridge: UNUserNotificationCenterDelegate {
    /// Show alerts even while the app is open, like the Android build does.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    /// Tapping the alert just brings the app forward (the system default); nothing extra to do.
    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        completionHandler()
    }
}
