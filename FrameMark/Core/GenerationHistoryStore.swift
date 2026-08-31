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
        load()
    }

    func addGeneration(
        prompt: String,
        durationSeconds: Int,
        aspectRatio: String,
        megapixels: Double,
        referenceMode: String,
        useLightningLoRA: Bool,
        taskID: String,
        remoteVideoURL: URL
    ) {
        let record = GenerationHistoryRecord(
            id: UUID(),
            createdAt: .now,
            prompt: prompt,
            durationSeconds: durationSeconds,
            aspectRatio: aspectRatio,
            megapixels: megapixels,
            referenceMode: referenceMode,
            useLightningLoRA: useLightningLoRA,
            taskID: taskID,
            remoteVideoURL: remoteVideoURL
        )
        records.insert(record, at: 0)
        save()

        Task { [weak self] in
            await self?.cacheVideo(for: record.id, from: remoteVideoURL)
        }
    }

    func delete(at offsets: IndexSet) {
        let deletedRecords = offsets.map { records[$0] }
        records.remove(atOffsets: offsets)
        for record in deletedRecords {
            removeCachedVideo(for: record)
        }
        save()
    }

    private func load() {
        guard let data = try? Data(contentsOf: GenerationHistoryStorage.recordsURL),
              let savedRecords = try? Self.decoder.decode([GenerationHistoryRecord].self, from: data)
        else { return }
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

    private func cacheVideo(for id: UUID, from remoteURL: URL) async {
        do {
            let (temporaryURL, response) = try await URLSession.shared.download(from: remoteURL)
            guard let httpResponse = response as? HTTPURLResponse, (200..<300).contains(httpResponse.statusCode) else { return }

            try FileManager.default.createDirectory(at: GenerationHistoryStorage.videosDirectory, withIntermediateDirectories: true)
            let fileExtension = remoteURL.pathExtension.isEmpty ? "mp4" : remoteURL.pathExtension
            let fileName = "\(id.uuidString).\(fileExtension)"
            let destinationURL = GenerationHistoryStorage.videoURL(fileName: fileName)
            try FileManager.default.copyItem(at: temporaryURL, to: destinationURL)

            guard let index = records.firstIndex(where: { $0.id == id }) else {
                try? FileManager.default.removeItem(at: destinationURL)
                return
            }
            records[index].cachedVideoFileName = fileName
            save()
        } catch {
            // 联网缓存失败不影响记录本身；下次仍可通过原 ComfyUI 地址播放。
        }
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
