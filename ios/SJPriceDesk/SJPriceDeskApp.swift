import SwiftUI

/// Satyanarayan Jewellers — Live Gold & Silver Price Desk, iPhone app.
///
/// A thin, zero-dependency WKWebView shell around the customer PWA, bundled
/// into the app so it works fully offline on first launch. See ios/README.md.
@main
struct SJPriceDeskApp: App {
    init() {
        // Route price-alert notifications through the system while the app runs.
        NotificationBridge.shared.install()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .background(Color(red: 7.0 / 255.0, green: 5.0 / 255.0, blue: 6.0 / 255.0).ignoresSafeArea())
        }
    }
}
