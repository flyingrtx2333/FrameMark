import Foundation

enum VideoAspectRatio: String, CaseIterable, Codable, Sendable {
    case portrait = "9:16"
    case landscape = "16:9"

    init(workflowValue: String) {
        let ratio = workflowValue.split(whereSeparator: { $0.isWhitespace }).first.map(String.init)
        self = Self(rawValue: ratio ?? "") ?? .landscape
    }

    var value: Double { self == .portrait ? 9.0 / 16.0 : 16.0 / 9.0 }
    var workflowValue: String {
        self == .portrait ? "9:16 (Portrait Widescreen)" : "16:9 (Widescreen)"
    }
}

/// Captured before the first suspension point. Submission never reads the live editor.
struct GenerationSubmissionSnapshot: Sendable {
    let projectID: UUID?
    let prompt: String
    let imageData: [Data]
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let seed: Int64
}

struct GenerationHistoryRecord: Identifiable, Codable, Hashable, Sendable {
    let id: UUID
    let createdAt: Date
    let prompt: String
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let taskID: String
    var projectID: UUID?
    let remoteVideoURL: URL
    var cachedVideoFileName: String?

    var previewAspectRatio: Double { VideoAspectRatio(workflowValue: aspectRatio).value }

    var playbackURL: URL {
        guard let name = cachedVideoFileName,
              let url = GenerationHistoryStorage.videoURL(fileName: name),
              FileManager.default.fileExists(atPath: url.path) else { return remoteVideoURL }
        return url
    }

    var hasCachedVideo: Bool { playbackURL.isFileURL }
}

enum GenerationHistoryStorage {
    static var baseDirectory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("FrameMark", isDirectory: true)
    }

    static func videoURL(fileName: String, baseDirectory: URL = baseDirectory) -> URL? {
        guard !fileName.isEmpty, fileName != ".", fileName != "..",
              !fileName.contains("/"), !fileName.contains("\\") else { return nil }
        return baseDirectory.appendingPathComponent("Generated Videos", isDirectory: true)
            .appendingPathComponent(fileName)
    }
}
