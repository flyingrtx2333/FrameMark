import SwiftUI

enum AppearancePreference: String, CaseIterable, Identifiable {
    case system
    case light
    case dark

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .system: "跟随系统"
        case .light: "日间"
        case .dark: "夜间"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

@MainActor
final class AppearanceSettings: ObservableObject {
    @Published var preference: AppearancePreference {
        didSet { UserDefaults.standard.set(preference.rawValue, forKey: Self.preferenceKey) }
    }

    var preferredColorScheme: ColorScheme? { preference.colorScheme }

    private static let preferenceKey = "com.flyingrtx.framemark.appearance"

    init(defaults: UserDefaults = .standard) {
        preference = AppearancePreference(rawValue: defaults.string(forKey: Self.preferenceKey) ?? "") ?? .system
    }
}
