import SwiftUI

/// Satyanarayan Jewellers — Admin Desk, iPhone app (owner's private tool).
///
/// A thin, zero-dependency WKWebView shell around the Admin Desk PWA,
/// loaded live from GitHub Pages on every launch (never bundled). See
/// ios/README.md. Unlike the customer app this build carries no notification
/// bridge — the Admin PWA does not use one.
@main
struct SJAdminDeskApp: App {
    var body: some Scene {
        WindowGroup {
            AdminContentView()
                .background(Color(red: 7.0 / 255.0, green: 5.0 / 255.0, blue: 6.0 / 255.0).ignoresSafeArea())
        }
    }
}
