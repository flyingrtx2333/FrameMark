import ActivityKit
import Foundation

struct GenerationActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        enum Phase: String, Codable, Hashable {
            case queued
            case generating
            case downloading
            case completed
            case failed
        }

        let phase: Phase
        let progress: Double
        let status: String
        let updatedAt: Date
    }

    let taskID: String
    let startedAt: Date
    let estimatedDuration: TimeInterval
}
