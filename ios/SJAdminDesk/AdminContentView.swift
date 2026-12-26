import SwiftUI

/// Root scene for the owner's Admin Desk: the live admin web app plus the
/// branded loading veil. No toast plumbing — the admin build has nothing to
/// block (it *is* the desk).
struct AdminContentView: View {
    @State private var isLoading = true
    @StateObject private var updateCheck = UpdateCheck()

    private let shellBlack = Color(red: 7.0 / 255.0, green: 5.0 / 255.0, blue: 6.0 / 255.0) // #070506

    var body: some View {
        ZStack {
            shellBlack
                .ignoresSafeArea()

            AdminWebView(isLoading: $isLoading)

            if isLoading {
                AdminLoadingOverlay()
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.25), value: isLoading)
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
    }
}

// MARK: - Loading veil (matches the Android loading overlay)

private struct AdminLoadingOverlay: View {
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
                Text("SJ ADMIN DESK")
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
        .accessibilityLabel("Loading SJ Admin Desk")
    }
}
