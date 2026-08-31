import SwiftUI
import UIKit

enum FrameMarkTheme {
    static let background = adaptive(light: 0xF8F3E8, dark: 0x090A0C)
    static let surface = adaptive(light: 0xFFFCF5, dark: 0x141518)
    static let ink = adaptive(light: 0x211B15, dark: 0xF4EEDF)
    static let muted = adaptive(light: 0x756B5D, dark: 0xA59E92)
    static let gold = adaptive(light: 0xAF791B, dark: 0xD6AA59)
    static let goldDeep = adaptive(light: 0x80550E, dark: 0x9A6B16)
    static let oxblood = adaptive(light: 0x6A2028, dark: 0xC9797E)
    static let line = adaptive(light: 0xE4D8C2, dark: 0x343236)
    static let cinematicBackground = adaptive(light: 0xFBF8F1, dark: 0x090A0C)
    static let cinematicSurface = adaptive(light: 0xFFFDF8, dark: 0x141518)
    static let cinematicRaised = adaptive(light: 0xF4EEDF, dark: 0x1B1C20)
    static let cinematicLine = adaptive(light: 0xE3D7C1, dark: 0x343236)
    static let cinematicText = adaptive(light: 0x282015, dark: 0xF4EEDF)
    static let cinematicMuted = adaptive(light: 0x796F60, dark: 0xA59E92)
    static let gradientTop = adaptive(light: 0xFFFCF6, dark: 0x111014)
    static let gradientBottom = adaptive(light: 0xF0E5CE, dark: 0x000000)
    static let primaryButtonText = adaptive(light: 0xFFFDF8, dark: 0x15110A)

    private static func adaptive(light: UInt, dark: UInt) -> Color {
        Color(uiColor: UIColor { traitCollection in
            UIColor(hex: traitCollection.userInterfaceStyle == .dark ? dark : light)
        })
    }
}

extension Color {
    init(hex: UInt, alpha: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: alpha)
    }
}

private extension UIColor {
    convenience init(hex: UInt, alpha: CGFloat = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

struct FrameMarkCardModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(18)
            .background(FrameMarkTheme.surface)
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(FrameMarkTheme.line.opacity(0.9), lineWidth: 1) }
            .shadow(color: FrameMarkTheme.ink.opacity(0.05), radius: 16, y: 8)
    }
}

struct CinematicPanelModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(16)
            .background(FrameMarkTheme.cinematicSurface.opacity(0.96))
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(FrameMarkTheme.cinematicLine.opacity(0.9), lineWidth: 1) }
    }
}

extension View {
    func framemarkCard() -> some View { modifier(FrameMarkCardModifier()) }
    func cinematicPanel() -> some View { modifier(CinematicPanelModifier()) }
}

struct BrandMark: View {
    var compact = false
    var inverted = false

    var body: some View {
        HStack(spacing: 9) {
            ZStack {
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .stroke(inverted ? FrameMarkTheme.gold : FrameMarkTheme.goldDeep, lineWidth: 1.5)
                Image(systemName: "play.fill")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(inverted ? FrameMarkTheme.gold : FrameMarkTheme.goldDeep)
            }
            .frame(width: 27, height: 24)

            if !compact {
                HStack(spacing: 4) {
                    Text("帧章").font(.system(size: 19, weight: .bold, design: .serif))
                }
                .foregroundStyle(inverted ? FrameMarkTheme.cinematicText : FrameMarkTheme.ink)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("帧章")
    }
}
