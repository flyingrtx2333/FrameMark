import Combine
import Foundation

@MainActor
final class ComfyUISettings: ObservableObject {
    static let builtInGatewayURL = URL(string: "https://www.flyingrtx.com/api/v1/frame-mark/comfyui/")!

    private let deviceID: String

    private enum Key {
        static let deviceID = "com.flyingrtx.framemark.comfy.deviceID"
    }

    init(defaults: UserDefaults = .standard) {
        let storedDeviceID = defaults.string(forKey: Key.deviceID)
        let resolvedDeviceID = storedDeviceID?.isEmpty == false ? storedDeviceID! : UUID().uuidString
        deviceID = resolvedDeviceID
        defaults.set(resolvedDeviceID, forKey: Key.deviceID)
    }

    var configuration: ComfyUIConfiguration {
        ComfyUIConfiguration(baseURL: Self.builtInGatewayURL, deviceID: deviceID, usesGateway: true)
    }
}

struct ComfyUIConfiguration: Sendable, Equatable {
    let baseURL: URL
    let deviceID: String
    let usesGateway: Bool
}
