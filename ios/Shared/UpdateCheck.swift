import SwiftUI
import UIKit

/// Two-step update check shared by both iPhone wrappers (SJ Price Desk and
/// SJ Admin Desk), the closest legal iOS equivalent of Android's in-app
/// updater — which Apple App Store Review Guideline 2.5.2 forbids here
/// (an app may not download or install executable code).
///
/// How it works — two steps, zero silent downloads:
///   1. On launch, fetch a version marker the shop already publishes on
///      GitHub Pages — `package.json`, kept in lockstep with the app version
///      by `npm run version:bump`. Compare it with this app's
///      CFBundleShortVersionString.
///   2. If the shop is ahead, show a one-tap gold banner ("Update available ·
///      v1.1.33"). Tapping it opens `updateURL` — today the repository's
///      Releases page (which carries install instructions), or the
///      TestFlight / App Store link once distribution exists. iOS itself
///      performs any actual installation.
///
/// The check never nags: network or parse failure is silent, and dismissing
/// the banner silences it until the next launch (or the next day's build).
/// It runs once per app launch. Nothing is fetched besides the marker, no
/// code is executed from the network, and no identifier leaves the device.
@MainActor
final class UpdateCheck: ObservableObject {
    /// What the banner shows when the shop has published a newer version.
    @Published private(set) var latestVersion: String?
    @Published private(set) var isAvailable = false
    @Published var isDismissed = false

    /// The version marker, served from the shop's own GitHub Pages site.
    /// A cache-busting query keeps Fastly/CDN from handing back a stale body.
    static let versionCheckURL = "https://satyanarayanjewellery.github.io/shop/package.json"

    /// Where "tap to update" lands. Replace with the TestFlight public link
    /// (or App Store URL) once distribution exists — a one-line change.
    static let updateURL = URL(string: "https://github.com/satyanarayanjewellery/shop/releases/latest")!

    private var didCheck = false

    /// Fire the check once per launch (no-ops on repeat calls).
    func check() {
        guard !didCheck else { return }
        didCheck = true
        Task {
            await refresh()
        }
    }

    private func refresh() async {
        guard let local = Self.localVersion else { return }
        let busted = versionCheckURL + "?v=\(Int(Date().timeIntervalSince1970))"
        guard let url = URL(string: busted) else { return }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 8

        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let remote = json["version"] as? String else { return }

        let remoteVersion = remote.trimmingCharacters(in: .whitespacesAndNewlines)
        if Self.isNewer(remoteVersion, than: local) {
            latestVersion = remoteVersion
            isAvailable = true
            isDismissed = false
        }
    }

    /// This app's marketing version, e.g. "1.1.32".
    static var localVersion: String? {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    }

    /// Lexicographic, numeric semver-ish compare: "1.1.33" is newer than
    /// "1.1.32"; a missing trailing component counts as 0; any pre-release
    /// suffix is ignored ("1.1.33-rc1" is treated as "1.1.33").
    static func isNewer(_ remote: String, than local: String) -> Bool {
        let remoteParts = versionParts(remote)
        let localParts = versionParts(local)
        for index in 0..<max(remoteParts.count, localParts.count) {
            let remoteValue = index < remoteParts.count ? remoteParts[index] : 0
            let localValue = index < localParts.count ? localParts[index] : 0
            if remoteValue != localValue {
                return remoteValue > localValue
            }
        }
        return false
    }

    private static func versionParts(_ version: String) -> [Int] {
        version
            .split(separator: ".")
            .compactMap { Int(String($0.prefix(while: \.isNumber))) }
    }

    /// Step 2: hand the user to the update destination. iOS performs the
    /// actual installation; nothing is downloaded or executed by this app.
    func openUpdate() {
        UIApplication.shared.open(Self.updateURL)
    }

    func dismiss() {
        isDismissed = true
    }
}

/// The one-tap gold capsule shown when a newer build exists. Sits above the
/// web view, below nothing else; tapping the capsule opens the update
/// destination, tapping ✕ silences the banner until the next launch.
struct UpdateBanner: View {
    @ObservedObject var check: UpdateCheck

    private let gold = Color(red: 0.898, green: 0.773, blue: 0.357)      // #E5C55B
    private let shellBlack = Color(red: 0.027, green: 0.020, blue: 0.024) // #070506

    var body: some View {
        if check.isAvailable, !check.isDismissed, let version = check.latestVersion {
            HStack(spacing: 10) {
                Button(action: { check.openUpdate() }) {
                    HStack(spacing: 8) {
                        Image(systemName: "arrow.up.circle.fill")
                            .font(.system(size: 15, weight: .semibold))
                        Text("Update available · v\(version) — tap to update")
                            .font(.footnote.weight(.semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Update available, version \(version). Opens the update page.")

                Button(action: { check.dismiss() }) {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .bold))
                        .padding(6)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss update notice")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(gold)
            .foregroundColor(shellBlack)
            .clipShape(Capsule())
            .overlay(Capsule().stroke(shellBlack.opacity(0.25), lineWidth: 1))
            .shadow(color: .black.opacity(0.45), radius: 12, x: 0, y: 4)
            .padding(.horizontal, 24)
            .transition(.move(edge: .top).combined(with: .opacity))
            .accessibilityElement(children: .contain)
        }
    }
}
