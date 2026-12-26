import SwiftUI

/// Root scene: the storefront plus a branded loading veil and transient
/// toast (used when someone taps an Admin link — this customer app can
/// never open the private desk).
struct ContentView: View {
    @State private var isLoading = true
    @State private var toastText: String?
    @State private var toastGeneration = 0
    @StateObject private var updateCheck = UpdateCheck()
    @Environment(\.scenePhase) private var scenePhase

    private let shellBlack = Color(red: 7.0 / 255.0, green: 5.0 / 255.0, blue: 6.0 / 255.0) // #070506

    var body: some View {
        ZStack {
            shellBlack
                .ignoresSafeArea()

            WebView(isLoading: $isLoading) { message in
                showToast(message)
            }

            if isLoading {
                LoadingOverlay()
                    .transition(.opacity)
            }

            if let toastText {
                VStack {
                    Spacer()
                    ToastBanner(text: toastText)
                        .transition(.opacity)
                        .padding(.bottom, 32)
                }
                .allowsHitTesting(false)
            }
        }
        .animation(.easeOut(duration: 0.25), value: isLoading)
        .animation(.easeOut(duration: 0.25), value: toastText)
        .animation(.easeOut(duration: 0.3), value: updateCheck.isAvailable)
        .animation(.easeOut(duration: 0.2), value: updateCheck.isDismissed)
        .overlay(alignment: .top) {
            // Two-step update check: banner hands off to iOS; nothing self-installs.
            UpdateBanner(check: updateCheck)
                .padding(.top, 10)
        }
        .onAppear {
            updateCheck.check()
            SeasonalIcon.applyIfNeeded()
        }
        .onChange(of: scenePhase) { phase in
            // The customer can be away flipping the switch in Settings;
            // refresh the snapshot when they come back.
            if phase == .active {
                NotificationBridge.shared.syncPermission()
            }
        }
    }

    private func showToast(_ text: String) {
        toastGeneration += 1
        let generation = toastGeneration
        toastText = text
        Task {
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            await MainActor.run {
                if toastGeneration == generation {
                    toastText = nil
                }
            }
        }
    }
}

// MARK: - Loading veil (matches the Android loading overlay)

private struct LoadingOverlay: View {
    private let gold = Color(red: 0.898, green: 0.773, blue: 0.357)      // #E5C55B
    private let shellBlack = Color(red: 0.027, green: 0.020, blue: 0.024) // #070506
    private let glow = Color(red: 0.102, green: 0.078, blue: 0.039)       // #1A140A
    private let caption = Color(red: 0.604, green: 0.569, blue: 0.498)    // #9A917F

    var body: some View {
        ZStack {
            shellBlack
                .ignoresSafeArea()
            RadialGradient(colors: [glow, shellBlack.opacity(0)],
                           center: UnitPoint(x: 0.5, y: 0.4),
                           startRadius: 20,
                           endRadius: 380)
                .ignoresSafeArea()

            VStack {
                Text("SJ PRICE DESK")
                    .font(.system(size: 20, weight: .bold))
                    .kerning(5.5)
                    .foregroundColor(gold)

                // gold hairline with a centred diamond ornament
                HStack(spacing: 8) {
                    Rectangle()
                        .fill(gold.opacity(0.3))
                        .frame(width: 44, height: 1)
                    Rectangle()
                        .fill(gold.opacity(0.5))
                        .frame(width: 6, height: 6)
                        .rotationEffect(.degrees(45))
                    Rectangle()
                        .fill(gold.opacity(0.3))
                        .frame(width: 44, height: 1)
                }
                .padding(.top, 14)

                ProgressView()
                    .progressViewStyle(.circular)
                    .tint(gold)
                    .scaleEffect(1.4)
                    .padding(.top, 28)

                Text("LOADING…")
                    .font(.system(size: 11))
                    .kerning(3.5)
                    .foregroundColor(caption)
                    .padding(.top, 12)
            }
        }
        .allowsHitTesting(true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading SJ Price Desk")
    }
}

// MARK: - Toast banner

private struct ToastBanner: View {
    let text: String

    private let gold = Color(red: 0.898, green: 0.773, blue: 0.357)

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundColor(.white)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Color(red: 0.15, green: 0.13, blue: 0.08).opacity(0.97))
            .clipShape(Capsule())
            .overlay(Capsule().stroke(gold.opacity(0.4), lineWidth: 1))
            .padding(.horizontal, 24)
            .accessibilityLabel(text)
    }
}
