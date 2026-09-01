import SwiftUI
import UIKit

enum FrameMarkTheme {
    static let background = adaptive(light: 0xF7F6F3, dark: 0x090A0C)
    static let surface = adaptive(light: 0xFFFFFF, dark: 0x141518)
    static let ink = adaptive(light: 0x1C1B19, dark: 0xF4EEDF)
    static let muted = adaptive(light: 0x77716A, dark: 0xA59E92)
    static let gold = adaptive(light: 0xBE8C36, dark: 0xD6AA59)
    static let goldDeep = adaptive(light: 0x8C621F, dark: 0x9A6B16)
    static let oxblood = adaptive(light: 0x6A2028, dark: 0xC9797E)
    static let line = adaptive(light: 0xE8D7B7, dark: 0x343236)
    static let cinematicBackground = adaptive(light: 0xFAFAF8, dark: 0x090A0C)
    static let cinematicSurface = adaptive(light: 0xFFFFFF, dark: 0x141518)
    static let cinematicRaised = adaptive(light: 0xF7F4EE, dark: 0x1B1C20)
    static let cinematicLine = adaptive(light: 0xE5C88F, dark: 0x343236)
    static let cinematicText = adaptive(light: 0x1C1B19, dark: 0xF4EEDF)
    static let cinematicMuted = adaptive(light: 0x817A71, dark: 0xA59E92)
    static let gradientTop = adaptive(light: 0xFFFFFF, dark: 0x111014)
    static let gradientBottom = adaptive(light: 0xF1ECE3, dark: 0x000000)
    static let primaryButtonText = adaptive(light: 0x3B2A10, dark: 0x15110A)
    static let champagneLight = adaptive(light: 0xF5DDAA, dark: 0xE7C784)
    static let porcelain = adaptive(light: 0xFEFDFC, dark: 0x171719)

    private static func adaptive(light: UInt, dark: UInt) -> Color {
        Color(uiColor: UIColor { traitCollection in
            UIColor(hex: traitCollection.userInterfaceStyle == .dark ? dark : light)
        })
    }
}

struct VIPCrystalBackground: View {
    var body: some View {
        GeometryReader { proxy in
            ZStack {
                LinearGradient(
                    colors: [FrameMarkTheme.gradientTop, FrameMarkTheme.cinematicBackground, FrameMarkTheme.gradientBottom],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )

                VIPCrystalRay()
                    .fill(
                        LinearGradient(
                            colors: [.white.opacity(0), FrameMarkTheme.champagneLight.opacity(0.18), .white.opacity(0.72)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .frame(width: proxy.size.width * 1.2, height: proxy.size.height * 0.34)
                    .rotationEffect(.degrees(-18))
                    .offset(x: -proxy.size.width * 0.24, y: -proxy.size.height * 0.27)

                VIPCrystalRay()
                    .fill(
                        LinearGradient(
                            colors: [.white.opacity(0.05), FrameMarkTheme.gold.opacity(0.07), .white.opacity(0.6)],
                            startPoint: .topTrailing,
                            endPoint: .bottomLeading
                        )
                    )
                    .frame(width: proxy.size.width * 1.35, height: proxy.size.height * 0.28)
                    .rotationEffect(.degrees(20))
                    .offset(x: proxy.size.width * 0.32, y: proxy.size.height * 0.12)

                RadialGradient(
                    colors: [FrameMarkTheme.champagneLight.opacity(0.16), .clear],
                    center: .center,
                    startRadius: 0,
                    endRadius: proxy.size.width * 0.62
                )
                .frame(width: proxy.size.width * 1.3, height: proxy.size.width * 0.7)
                .offset(y: proxy.size.height * 0.42)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

private struct VIPCrystalRay: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX, y: rect.minY + rect.height * 0.14))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - rect.width * 0.12, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.08, y: rect.maxY - rect.height * 0.18))
        path.closeSubpath()
        return path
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
