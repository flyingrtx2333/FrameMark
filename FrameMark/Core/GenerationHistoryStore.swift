import Foundation

struct GenerationHistoryRecord: Identifiable, Codable, Hashable {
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

    var playbackURL: URL {
        guard let cachedVideoFileName else { return remoteVideoURL }
        let localURL = GenerationHistoryStorage.videoURL(fileName: cachedVideoFileName)
        return FileManager.default.fileExists(atPath: localURL.path) ? localURL : remoteVideoURL
    }

    var hasCachedVideo: Bool {
        playbackURL.isFileURL
    }
}

@MainActor
final class GenerationHistoryStore: ObservableObject {
    @Published private(set) var records: [GenerationHistoryRecord] = []

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()

    init() {
        reload()
    }

    @discardableResult
    func addGeneration(
        prompt: String,
        durationSeconds: Int,
        aspectRatio: String,
        megapixels: Double,
        referenceMode: String,
        useLightningLoRA: Bool,
        taskID: String,
        projectID: UUID?,
        remoteVideoURL: URL,
        downloadedVideoURL: URL
    ) throws -> URL {
        if let existing = records.first(where: { $0.taskID == taskID }) {
            if downloadedVideoURL.path.hasPrefix(FileManager.default.temporaryDirectory.path) {
                try? FileManager.default.removeItem(at: downloadedVideoURL)
            }
            return existing.playbackURL
        }
        var record = GenerationHistoryRecord(
            id: UUID(),
            createdAt: .now,
            prompt: prompt,
            durationSeconds: durationSeconds,
            aspectRatio: aspectRatio,
            megapixels: megapixels,
            referenceMode: referenceMode,
            useLightningLoRA: useLightningLoRA,
            taskID: taskID,
            projectID: projectID,
            remoteVideoURL: remoteVideoURL
        )
        record.cachedVideoFileName = try persistDownloadedVideo(
            from: downloadedVideoURL,
            recordID: record.id,
            remoteURL: remoteVideoURL
        )
        records.insert(record, at: 0)
        save()
        return record.playbackURL
    }

    func delete(at offsets: IndexSet) {
        let deletedRecords = offsets.map { records[$0] }
        records.remove(atOffsets: offsets)
        for record in deletedRecords {
            removeCachedVideo(for: record)
        }
        save()
    }

    func delete(recordsWithIDs ids: [UUID]) {
        let idSet = Set(ids)
        let deletedRecords = records.filter { idSet.contains($0.id) }
        records.removeAll { idSet.contains($0.id) }
        for record in deletedRecords {
            removeCachedVideo(for: record)
        }
        save()
    }

    func records(for projectID: UUID?) -> [GenerationHistoryRecord] {
        guard let projectID else { return records }
        return records.filter { $0.projectID == projectID }
    }

    func reassignRecords(from sourceProjectID: UUID, to destinationProjectID: UUID) {
        for index in records.indices where records[index].projectID == sourceProjectID {
            records[index].projectID = destinationProjectID
        }
        save()
    }

    func reload() {
        guard let data = try? Data(contentsOf: GenerationHistoryStorage.recordsURL),
              let savedRecords = try? Self.decoder.decode([GenerationHistoryRecord].self, from: data)
        else {
            records = []
            return
        }
        records = savedRecords.sorted { $0.createdAt > $1.createdAt }
    }

    private func save() {
        do {
            try FileManager.default.createDirectory(at: GenerationHistoryStorage.baseDirectory, withIntermediateDirectories: true)
            let data = try Self.encoder.encode(records)
            try data.write(to: GenerationHistoryStorage.recordsURL, options: .atomic)
        } catch {
            assertionFailure("无法保存生成历史：\(error.localizedDescription)")
        }
    }

    private func persistDownloadedVideo(from sourceURL: URL, recordID: UUID, remoteURL: URL) throws -> String {
        try FileManager.default.createDirectory(at: GenerationHistoryStorage.videosDirectory, withIntermediateDirectories: true)
        let fileExtension = remoteURL.pathExtension.isEmpty ? "mp4" : remoteURL.pathExtension
        let fileName = "\(recordID.uuidString).\(fileExtension)"
        let destinationURL = GenerationHistoryStorage.videoURL(fileName: fileName)
        try FileManager.default.copyItem(at: sourceURL, to: destinationURL)
        if sourceURL.path.hasPrefix(FileManager.default.temporaryDirectory.path) {
            try? FileManager.default.removeItem(at: sourceURL)
        }
        return fileName
    }

    private func removeCachedVideo(for record: GenerationHistoryRecord) {
        guard let fileName = record.cachedVideoFileName else { return }
        try? FileManager.default.removeItem(at: GenerationHistoryStorage.videoURL(fileName: fileName))
    }
}

private enum GenerationHistoryStorage {
    static var baseDirectory: URL {
        let applicationSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return applicationSupport.appendingPathComponent("FrameMark", isDirectory: true)
    }

    static var recordsURL: URL {
        baseDirectory.appendingPathComponent("generation-history.json")
    }

    static var videosDirectory: URL {
        baseDirectory.appendingPathComponent("Generated Videos", isDirectory: true)
    }

    static func videoURL(fileName: String) -> URL {
        videosDirectory.appendingPathComponent(fileName)
    }
}
