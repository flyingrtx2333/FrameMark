import Combine
import Foundation

@MainActor
final class ComfyUISettings: ObservableObject {
    @Published var host: String { didSet { save() } }
    @Published var port: String { didSet { save() } }

    private enum Key {
        static let host = "com.flyingrtx.framemark.comfy.host"
        static let port = "com.flyingrtx.framemark.comfy.port"
    }

    init(defaults: UserDefaults = .standard) {
        host = defaults.string(forKey: Key.host) ?? ""
        port = defaults.string(forKey: Key.port) ?? "55578"
    }

    var configuration: ComfyUIConfiguration? {
        let normalizedHost = host
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "https://", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !normalizedHost.isEmpty,
              !normalizedHost.contains("/"),
              let value = Int(port),
              (1...65535).contains(value)
        else { return nil }
        return ComfyUIConfiguration(host: normalizedHost, port: value)
    }

    var endpointLabel: String {
        guard let configuration else { return "未配置" }
        return configuration.baseURL.absoluteString
    }

    private func save() {
        UserDefaults.standard.set(host, forKey: Key.host)
        UserDefaults.standard.set(port, forKey: Key.port)
    }
}

struct ComfyUIConfiguration: Sendable, Equatable {
    let host: String
    let port: Int

    var baseURL: URL {
        URL(string: "http://\(host):\(port)")!
    }
}
