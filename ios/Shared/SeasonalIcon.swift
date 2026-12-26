import UIKit

/// Seasonal launcher icons — the iPhone counterpart of Android's seasonal
/// activity-aliases (see android/app/.../MainActivity.java `seasonKeyFor` and
/// the aliases in AndroidManifest.xml). The calendar mirrors
/// the Android wrapper's `seasonKeyFor` calendar:
///
///   December              → AppIcon-Santa (through 6 January)
///   January 1–6           → AppIcon-Santa
///   January 7 onwards     → AppIcon-NewYear
///   March                 → AppIcon-Holi
///   April                 → AppIcon-Utkal
///   June                  → AppIcon-Raja
///   August                → AppIcon-Tricolour
///   October & November    → AppIcon-Diya
///   anything else         → the default AppIcon
///
/// Unlike Android — which enables/disables activity-aliases silently — iOS
/// cannot repaint a home-screen icon silently. Every `setAlternateIconName`
/// call surfaces a system confirmation alert ("You have changed the icon for
/// …") that the user cannot suppress. That is why this file guards
/// itself with the current icon: the alert only fires when the desired icon
/// actually differs, i.e. roughly seven transitions a year. If that ever
/// feels noisy, the right fix is an explicit "choose your icon" setting —
/// not removing the calendar.
enum SeasonalIcon {
    /// season key → CFBundleAlternateIcons key (also the PNG filename stem).
    static let alternateIcons: [String: String] = [
        "santa": "AppIcon-Santa",
        "newyear": "AppIcon-NewYear",
        "holi": "AppIcon-Holi",
        "utkal": "AppIcon-Utkal",
        "raja": "AppIcon-Raja",
        "tricolour": "AppIcon-Tricolour",
        "diya": "AppIcon-Diya",
    ]

    /// The season a date wears, or nil for the undressed months. Gregorian,
    /// matching Android's default calendar.
    static func seasonKey(for date: Date) -> String? {
        let parts = Calendar(identifier: .gregorian).dateComponents([.month, .day], from: date)
        switch parts.month ?? 0 {
        case 12:
            return "santa"
        case 1:
            return (parts.day ?? 0) <= 6 ? "santa" : "newyear"
        case 3:
            return "holi"
        case 4:
            return "utkal"
        case 6:
            return "raja"
        case 8:
            return "tricolour"
        case 10, 11:
            return "diya"
        default:
            return nil
        }
    }

    /// The bundle icon name for a date, or nil to wear the default asset-catalog icon.
    static func iconName(for date: Date) -> String? {
        guard let key = seasonKey(for: date) else { return nil }
        return alternateIcons[key]
    }

    /// Repaint the home-screen icon to the one today wears. No-ops — and shows
    /// nothing — when the icon already matches, or the device does not
    /// support alternate icons.
    static func applyIfNeeded(date: Date = Date()) {
        guard UIApplication.shared.supportsAlternateIcons else { return }
        let desired = iconName(for: date)
        let current = UIApplication.shared.alternateIconName // nil = default icon
        guard desired != current else { return }
        UIApplication.shared.setAlternateIconName(desired) { error in
            if let error {
                NSLog("SJ: could not set seasonal icon: %@", error.localizedDescription)
            }
        }
    }
}
