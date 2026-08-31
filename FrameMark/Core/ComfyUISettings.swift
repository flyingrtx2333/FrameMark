import Combine
import Foundation

@MainActor
final class ComfyUISettings: ObservableObject {
    static let builtInGatewayURL = URL(string: "https://www.flyingrtx.com/api/v1/frame-mark/comfyui/")!

    @Published var usesCustomServer: Bool { didSet { save() } }
    @Published var customServerURL: String { didSet { save() } }

    private let defaults: UserDefaults
    private let deviceID: String

    private enum Key {
        static let usesCustomServer = "com.flyingrtx.framemark.comfy.usesCustomServer"
        static let customServerURL = "com.flyingrtx.framemark.comfy.customServerURL"
        static let deviceID = "com.flyingrtx.framemark.comfy.deviceID"
        static let legacyHost = "com.flyingrtx.framemark.comfy.host"
        static let legacyPort = "com.flyingrtx.framemark.comfy.port"
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let storedDeviceID = defaults.string(forKey: Key.deviceID)
        let resolvedDeviceID = storedDeviceID?.isEmpty == false ? storedDeviceID! : UUID().uuidString
        deviceID = resolvedDeviceID
        defaults.set(resolvedDeviceID, forKey: Key.deviceID)

        usesCustomServer = defaults.bool(forKey: Key.usesCustomServer)
        if let saved = defaults.string(forKey: Key.customServerURL), !saved.isEmpty {
            customServerURL = saved
        } else if let legacyHost = defaults.string(forKey: Key.legacyHost), !legacyHost.isEmpty {
            let port = defaults.string(forKey: Key.legacyPort) ?? "55578"
            customServerURL = "http://\(legacyHost):\(port)"
        } else {
            customServerURL = "http://encode-host:55578"
        }
    }

    var configuration: ComfyUIConfiguration? {
        if !usesCustomServer {
            return ComfyUIConfiguration(baseURL: Self.builtInGatewayURL, deviceID: deviceID, usesGateway: true)
        }
        let raw = customServerURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var components = URLComponents(string: raw),
              ["http", "https"].contains(components.scheme?.lowercased() ?? ""),
              components.host?.isEmpty == false,
              components.user == nil,
              components.password == nil,
              components.path.isEmpty || components.path == "/"
        else { return nil }
        components.path = ""
        guard let url = components.url else { return nil }
        return ComfyUIConfiguration(baseURL: url, deviceID: deviceID, usesGateway: false)
    }

    var endpointLabel: String {
        usesCustomServer ? (configuration?.baseURL.absoluteString ?? "自定义地址无效") : "FrameMark 内置服务"
    }

    private func save() {
        defaults.set(usesCustomServer, forKey: Key.usesCustomServer)
        defaults.set(customServerURL, forKey: Key.customServerURL)
    }
}

struct ComfyUIConfiguration: Sendable, Equatable {
    let baseURL: URL
    let deviceID: String
    let usesGateway: Bool
}
