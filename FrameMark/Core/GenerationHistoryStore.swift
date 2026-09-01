import Foundation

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
    @Published private(set) var favoriteRecordIDs: Set<UUID> = []

    private let favoriteRecordIDsKey = "framemark.favoriteGenerationRecordIDs"

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()

    init() {
        loadFavorites()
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
    ) async throws -> URL {
        if let existing = records.first(where: { $0.taskID == taskID }) {
            if downloadedVideoURL.path.hasPrefix(FileManager.default.temporaryDirectory.path) {
                await GenerationHistoryPersistence.shared.removeFile(at: downloadedVideoURL)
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
        record.cachedVideoFileName = try await GenerationHistoryPersistence.shared.persistDownloadedVideo(
            from: downloadedVideoURL,
            recordID: record.id,
            remoteURL: remoteVideoURL
        )
        records.insert(record, at: 0)
        do {
            try await GenerationHistoryPersistence.shared.save(records)
        } catch {
            NSLog("无法保存生成历史：\(error.localizedDescription)")
        }
        return record.playbackURL
    }

    func delete(at offsets: IndexSet) {
        let deletedRecords = offsets.map { records[$0] }
        records.remove(atOffsets: offsets)
        removeFavorites(for: deletedRecords)
        let remainingRecords = records
        Task {
            await GenerationHistoryPersistence.shared.deleteVideos(for: deletedRecords)
            try? await GenerationHistoryPersistence.shared.save(remainingRecords)
        }
    }

    func delete(recordsWithIDs ids: [UUID]) {
        let idSet = Set(ids)
        let deletedRecords = records.filter { idSet.contains($0.id) }
        records.removeAll { idSet.contains($0.id) }
        removeFavorites(for: deletedRecords)
        let remainingRecords = records
        Task {
            await GenerationHistoryPersistence.shared.deleteVideos(for: deletedRecords)
            try? await GenerationHistoryPersistence.shared.save(remainingRecords)
        }
    }

    func records(for projectID: UUID?) -> [GenerationHistoryRecord] {
        guard let projectID else { return records }
        return records.filter { $0.projectID == projectID }
    }

    func isFavorite(_ recordID: UUID) -> Bool {
        favoriteRecordIDs.contains(recordID)
    }

    func toggleFavorite(recordID: UUID) {
        if favoriteRecordIDs.contains(recordID) {
            favoriteRecordIDs.remove(recordID)
        } else {
            favoriteRecordIDs.insert(recordID)
        }
        saveFavorites()
    }

    func reassignRecords(from sourceProjectID: UUID, to destinationProjectID: UUID) {
        for index in records.indices where records[index].projectID == sourceProjectID {
            records[index].projectID = destinationProjectID
        }
        let updatedRecords = records
        Task { try? await GenerationHistoryPersistence.shared.save(updatedRecords) }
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

    private func loadFavorites() {
        let storedIDs = UserDefaults.standard.stringArray(forKey: favoriteRecordIDsKey) ?? []
        favoriteRecordIDs = Set(storedIDs.compactMap(UUID.init(uuidString:)))
    }

    private func saveFavorites() {
        UserDefaults.standard.set(
            favoriteRecordIDs.map(\.uuidString).sorted(),
            forKey: favoriteRecordIDsKey
        )
    }

    private func removeFavorites(for records: [GenerationHistoryRecord]) {
        let deletedIDs = Set(records.map(\.id))
        guard !favoriteRecordIDs.isDisjoint(with: deletedIDs) else { return }
        favoriteRecordIDs.subtract(deletedIDs)
        saveFavorites()
    }

}

private actor GenerationHistoryPersistence {
    static let shared = GenerationHistoryPersistence()

    func save(_ records: [GenerationHistoryRecord]) throws {
        try FileManager.default.createDirectory(at: GenerationHistoryStorage.baseDirectory, withIntermediateDirectories: true)
        let data = try encoder.encode(records)
        try data.write(to: GenerationHistoryStorage.recordsURL, options: .atomic)
    }

    func persistDownloadedVideo(from sourceURL: URL, recordID: UUID, remoteURL: URL) throws -> String {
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

    func deleteVideos(for records: [GenerationHistoryRecord]) {
        for record in records {
            guard let fileName = record.cachedVideoFileName else { continue }
            try? FileManager.default.removeItem(at: GenerationHistoryStorage.videoURL(fileName: fileName))
        }
    }

    func removeFile(at url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    private let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }()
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
