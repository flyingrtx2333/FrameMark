import Combine
import Foundation
import Security

@MainActor
final class PromptOptimizerSettings: ObservableObject {
    @Published var gatewayURL: String { didSet { saveURL() } }

    private enum Key {
        static let gatewayURL = "com.flyingrtx.framemark.optimizer.gatewayURL"
        static let legacyAPIKeyAccount = "prompt-optimizer-api-key"
        static let legacyKeychainService = "com.flyingrtx.framemark"
    }

    init(defaults: UserDefaults = .standard) {
        gatewayURL = defaults.string(forKey: Key.gatewayURL)
            ?? "https://www.flyingrtx.com/api/v1/frame-mark/"
        Self.removeLegacyAPIKey()
    }

    var configuration: PromptOptimizerConfiguration? {
        let rawURL = gatewayURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedURL = rawURL.hasSuffix("/") ? rawURL : "\(rawURL)/"
        guard let url = URL(string: normalizedURL),
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(url.host?.lowercased() ?? "")),
              url.host != nil
        else { return nil }
        return PromptOptimizerConfiguration(baseURL: url)
    }

    var endpointLabel: String {
        configuration?.baseURL.absoluteString ?? "未配置"
    }

    private func saveURL() {
        UserDefaults.standard.set(gatewayURL, forKey: Key.gatewayURL)
    }

    private static func removeLegacyAPIKey() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Key.legacyKeychainService,
            kSecAttrAccount as String: Key.legacyAPIKeyAccount,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

struct PromptOptimizerConfiguration: Sendable, Equatable {
    let baseURL: URL
}
