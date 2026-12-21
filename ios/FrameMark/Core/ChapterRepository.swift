import AVFoundation
import Foundation

struct ChapterLibrary: Sendable {
    let chapters: [LifeChapter]
    let unreadableCount: Int
}

struct ChapterExportReceipt: Codable, Sendable {
    let revision: Int
    let fileName: String
    let duration: Double
}

/// Separate from AI-generation history and the previous workspace format. Never touches original Photos assets.
actor ChapterRepository {
    static let shared = ChapterRepository()
    let root: URL
    init(root: URL = GenerationHistoryStorage.baseDirectory.appendingPathComponent("Life Chapters", isDirectory: true)) {
        self.root = root
    }

    func list() throws -> ChapterLibrary {
        try safeDirectory(root)
        guard FileManager.default.fileExists(atPath: root.path) else { return ChapterLibrary(chapters: [], unreadableCount: 0) }
        var chapters: [LifeChapter] = [], failures = 0
        for url in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) {
            guard let id = UUID(uuidString: url.lastPathComponent) else { continue }
            do { chapters.append(try load(id)) } catch { failures += 1 }
        }
        return ChapterLibrary(chapters: chapters.sorted { $0.updatedAt > $1.updatedAt }, unreadableCount: failures)
    }

    func create(occasion: ChapterOccasion) throws -> LifeChapter {
        let draft = LifeChapter(occasion: occasion, now: Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970)))
        let directory = try directory(draft.id)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        do { try encode(draft).write(to: directory.appendingPathComponent("chapter.json"), options: .atomic) }
        catch { try? FileManager.default.removeItem(at: directory); throw error }
        return draft
    }

    func load(_ id: UUID) throws -> LifeChapter {
        let url = try file("chapter.json", id: id)
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        let draft = try decoder.decode(LifeChapter.self, from: Data(contentsOf: url))
        guard draft.id == id else { throw ChapterError.invalidDraft }
        try draft.validate()
        return draft
    }

    func save(_ draft: LifeChapter, expectedRevision: Int) throws -> LifeChapter {
        let previous = try load(draft.id)
        guard previous.revision == expectedRevision, draft.revision == expectedRevision else { throw ChapterError.conflict }
        try draft.validate()
        for photo in draft.photos { _ = try readableAsset(photo.fileName, id: draft.id) }
        if let voice = draft.voice { _ = try readableAsset(voice.fileName, id: draft.id) }
        var next = draft; next.revision += 1; next.updatedAt = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
        try encode(next).write(to: file("chapter.json", id: draft.id), options: .atomic)
        return next
    }

    func importPhoto(_ data: Data, id: UUID) throws -> ChapterPhoto {
        _ = try load(id)
        guard data.count <= 40 * 1_024 * 1_024,
              let jpeg = ImageDownsampler.jpeg(from: data, maximumPixels: 2048, quality: 0.9) else { throw ChapterError.invalidImage }
        let photoID = UUID(), name = "photo-\(UUID().uuidString).jpg"
        try jpeg.write(to: file(name, id: id), options: .atomic)
        return ChapterPhoto(id: photoID, fileName: name)
    }

    func importVoice(_ data: Data, extension suffix: String, id: UUID) async throws -> ChapterVoice {
        _ = try load(id)
        let ext = suffix.lowercased()
        guard !data.isEmpty, data.count <= 25 * 1_024 * 1_024, ChapterPaths.audioExtensions.contains(ext) else { throw ChapterError.invalidVoice }
        let name = "voice-\(UUID().uuidString).\(ext)"
        // Use one owned immutable file. The manifest only references it after validation succeeds.
        let destination = try file(name, id: id)
        try data.write(to: destination, options: .atomic)
        do {
            let asset = AVURLAsset(url: destination)
            let duration = try await asset.load(.duration).seconds
            let tracks = try await asset.loadTracks(withMediaType: .audio)
            try Task.checkCancellation()
            guard duration.isFinite, (0.1...180).contains(duration), !tracks.isEmpty else { throw ChapterError.invalidVoice }
            return ChapterVoice(fileName: name, duration: duration)
        } catch { try? FileManager.default.removeItem(at: destination); throw error }
    }

    func thumbnail(_ photo: ChapterPhoto, id: UUID) throws -> Data {
        let bytes = try Data(contentsOf: readableAsset(photo.fileName, id: id))
        guard let preview = ImageDownsampler.jpeg(from: bytes, maximumPixels: 240, quality: 0.8) else { throw ChapterError.invalidImage }
        return preview
    }

    func assetDirectory(id: UUID) throws -> URL { try directory(id) }
    func assetURL(_ name: String, id: UUID) throws -> URL { try readableAsset(name, id: id) }
    func newExportURL(id: UUID) throws -> URL { try file("film-\(UUID().uuidString).mp4", id: id) }

    func recordExport(_ receipt: ChapterExportReceipt, id: UUID) throws {
        let draft = try load(id)
        guard draft.revision == receipt.revision,
              ChapterPaths.isOwnedName(receipt.fileName, prefix: "film-", extensions: ["mp4"]),
              receipt.duration.isFinite, receipt.duration > 0 else { throw ChapterError.conflict }
        _ = try readableAsset(receipt.fileName, id: id)
        try JSONEncoder().encode(receipt).write(to: file("export.json", id: id), options: .atomic)
    }

    func currentExport(id: UUID) throws -> URL? {
        let draft = try load(id)
        let receiptURL = try file("export.json", id: id)
        guard FileManager.default.fileExists(atPath: receiptURL.path) else { return nil }
        let receipt = try JSONDecoder().decode(ChapterExportReceipt.self, from: Data(contentsOf: receiptURL))
        guard receipt.revision == draft.revision,
              ChapterPaths.isOwnedName(receipt.fileName, prefix: "film-", extensions: ["mp4"]) else { return nil }
        return try readableAsset(receipt.fileName, id: id)
    }

    private func directory(_ id: UUID) throws -> URL {
        let url = root.appendingPathComponent(id.uuidString, isDirectory: true)
        try safeDirectory(url)
        return url
    }
    private func file(_ name: String, id: UUID) throws -> URL {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\\"), !name.contains("\0") else { throw ChapterError.unsafePath }
        let url = try directory(id).appendingPathComponent(name)
        if (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true { throw ChapterError.unsafePath }
        return url
    }
    private func readableAsset(_ name: String, id: UUID) throws -> URL {
        let url = try file(name, id: id)
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true, (values.fileSize ?? 0) > 0 else { throw ChapterError.missingAsset }
        return url
    }
    private func safeDirectory(_ url: URL) throws {
        var current = url.standardizedFileURL
        let stop = root.deletingLastPathComponent().standardizedFileURL
        while current != stop {
            if (try? current.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true { throw ChapterError.unsafePath }
            let parent = current.deletingLastPathComponent()
            guard parent != current else { throw ChapterError.unsafePath }
            current = parent
        }
    }
    private func encode(_ draft: LifeChapter) throws -> Data {
        let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601; encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(draft)
    }
}
