import Foundation

struct HistorySnapshot: Sendable {
    let revision: UInt64
    let records: [GenerationHistoryRecord]
    let recordsByProject: [UUID: [GenerationHistoryRecord]]
}

enum HistoryRepositoryError: LocalizedError {
    case deletedGeneration
    case unsupportedVersion
    var errorDescription: String? {
        switch self {
        case .deletedGeneration: "这条生成记录已经被删除"
        case .unsupportedVersion: "历史文件版本较新，请更新 App 后再打开"
        }
    }
}

/// No await inside read/modify/commit: actor reentrancy cannot interleave a transaction.
actor HistoryRepository {
    static let shared = HistoryRepository()
    private let directory: URL
    private var document: Document?
    private var needsLegacyBackup = false
    private var revision: UInt64 = 0
    private var recordsByTask: [String: GenerationHistoryRecord] = [:]
    private var projection = HistorySnapshot(revision: 0, records: [], recordsByProject: [:])
    private var observers: [UUID: AsyncStream<HistorySnapshot>.Continuation] = [:]

    private struct Document: Codable {
        var version = 1
        var records: [GenerationHistoryRecord] = []
        var deletedTaskIDs: Set<String> = []
    }

    init(directory: URL = GenerationHistoryStorage.baseDirectory) { self.directory = directory }

    func snapshot() throws -> HistorySnapshot { try loadIfNeeded(); return projection }

    func updates() -> AsyncStream<HistorySnapshot> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<HistorySnapshot>.makeStream(bufferingPolicy: .bufferingNewest(1))
        observers[id] = continuation
        if document != nil { continuation.yield(projection) }
        continuation.onTermination = { [weak self] _ in Task { await self?.removeObserver(id) } }
        return stream
    }

    func record(taskID: String) throws -> GenerationHistoryRecord? {
        try loadIfNeeded()
        if document!.deletedTaskIDs.contains(taskID) { throw HistoryRepositoryError.deletedGeneration }
        return recordsByTask[taskID]
    }

    func cachedRecord(taskID: String) throws -> GenerationHistoryRecord? {
        guard let record = try record(taskID: taskID), let name = record.cachedVideoFileName,
              let url = videoURL(name), FileManager.default.fileExists(atPath: url.path) else { return nil }
        return record
    }

    @discardableResult
    func upsert(_ proposed: GenerationHistoryRecord, downloadedVideoURL source: URL) throws -> GenerationHistoryRecord {
        defer { removeStagedFile(source) }
        try loadIfNeeded()
        if document!.deletedTaskIDs.contains(proposed.taskID) { throw HistoryRepositoryError.deletedGeneration }
        let existing = recordsByTask[proposed.taskID]
        if let existing, let name = existing.cachedVideoFileName,
           let url = videoURL(name), FileManager.default.fileExists(atPath: url.path) { return existing }
        var record = existing ?? proposed
        // Never overwrite a committed video until its replacement index is durable.
        let name = "\(record.id.uuidString)-\(UUID().uuidString).mp4"
        let destination = videoURL(name)!
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        do {
            if isStagedFile(source) {
                do { try FileManager.default.moveItem(at: source, to: destination) }
                catch { try FileManager.default.copyItem(at: source, to: destination) }
            } else { try FileManager.default.copyItem(at: source, to: destination) }
        } catch { try? FileManager.default.removeItem(at: destination); throw error }
        record.cachedVideoFileName = name
        var next = document!
        next.records.removeAll { $0.taskID == record.taskID }
        // The array is already sorted; inserting one record avoids sorting the full history again.
        let position = next.records.firstIndex { $0.createdAt < record.createdAt } ?? next.records.endIndex
        next.records.insert(record, at: position)
        do { try commit(next) }
        catch {
            try? FileManager.default.removeItem(at: destination)
            throw error // Caller must retain the pending task for recovery.
        }
        if let oldName = existing?.cachedVideoFileName, let oldURL = videoURL(oldName) {
            try? FileManager.default.removeItem(at: oldURL)
        }
        return record
    }

    func delete(ids: Set<UUID>) throws {
        try loadIfNeeded()
        var next = document!
        let removed = next.records.filter { ids.contains($0.id) }
        guard !removed.isEmpty else { return }
        next.deletedTaskIDs.formUnion(removed.map(\.taskID))
        next.records.removeAll { ids.contains($0.id) }
        try commit(next) // Failed index writes must not destroy the user's videos.
        for record in removed {
            if let name = record.cachedVideoFileName, let url = videoURL(name) { try? FileManager.default.removeItem(at: url) }
        }
    }

    func reassign(from source: UUID, to destination: UUID) throws {
        try loadIfNeeded()
        guard source != destination, projection.recordsByProject[source] != nil else { return }
        var next = document!
        for index in next.records.indices where next.records[index].projectID == source { next.records[index].projectID = destination }
        try commit(next)
    }

    private var indexURL: URL { directory.appendingPathComponent("generation-history.json") }
    private func videoURL(_ name: String) -> URL? { GenerationHistoryStorage.videoURL(fileName: name, baseDirectory: directory) }
    private func removeObserver(_ id: UUID) { observers.removeValue(forKey: id) }

    private func loadIfNeeded() throws {
        guard document == nil else { return }
        let interval = PerformanceTrace.signposter.beginInterval("HistoryColdLoad", id: PerformanceTrace.signposter.makeSignpostID())
        defer { PerformanceTrace.signposter.endInterval("HistoryColdLoad", interval) }
        guard FileManager.default.fileExists(atPath: indexURL.path) else { document = Document(); return }
        let data = try Data(contentsOf: indexURL)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        if let legacy = try? decoder.decode([GenerationHistoryRecord].self, from: data) {
            document = Document(records: legacy.sorted { $0.createdAt > $1.createdAt })
            needsLegacyBackup = true
        } else {
            var loaded = try decoder.decode(Document.self, from: data)
            guard loaded.version == 1 else { throw HistoryRepositoryError.unsupportedVersion }
            loaded.records.sort { $0.createdAt > $1.createdAt }
            document = loaded
        }
        rebuildIndexes()
        // Corrupt data propagates; it must never become an empty writable history.
    }

    private func commit(_ next: Document) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(next)
        if needsLegacyBackup {
            let backup = directory.appendingPathComponent("generation-history-legacy.json")
            if !FileManager.default.fileExists(atPath: backup.path) { try Data(contentsOf: indexURL).write(to: backup, options: .atomic) }
        }
        try data.write(to: indexURL, options: .atomic)
        needsLegacyBackup = false
        document = next
        revision &+= 1
        rebuildIndexes()
        for observer in observers.values { observer.yield(projection) }
    }

    private func rebuildIndexes() {
        let records = document?.records ?? []
        var groups: [UUID: [GenerationHistoryRecord]] = [:]
        recordsByTask = [:]
        for record in records {
            if let id = record.projectID { groups[id, default: []].append(record) }
            if recordsByTask[record.taskID] == nil { recordsByTask[record.taskID] = record }
        }
        projection = HistorySnapshot(revision: revision, records: records, recordsByProject: groups)
    }

    private func isStagedFile(_ url: URL) -> Bool {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path + "/"
        return url.isFileURL && url.resolvingSymlinksInPath().standardizedFileURL.path.hasPrefix(root)
            && url.lastPathComponent.hasPrefix("framemark-output-") && url.pathExtension == "mp4"
    }
    private func removeStagedFile(_ url: URL) { if isStagedFile(url) { try? FileManager.default.removeItem(at: url) } }
}
