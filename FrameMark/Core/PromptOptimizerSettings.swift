import Combine
import Foundation

@MainActor
final class PromptOptimizerSettings: ObservableObject {
    private static let builtInGatewayURL = URL(string: "https://www.flyingrtx.com/api/v1/frame-mark/")!

    var configuration: PromptOptimizerConfiguration {
        PromptOptimizerConfiguration(baseURL: Self.builtInGatewayURL)
    }
}

struct PromptOptimizerConfiguration: Sendable, Equatable {
    let baseURL: URL
}
