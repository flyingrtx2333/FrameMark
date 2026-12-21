import Combine
import Foundation

/// UI projection only. The repository, not individual views/stores, owns persisted history.
@MainActor
final class GenerationHistoryStore: ObservableObject {
    @Published private(set) var records: [GenerationHistoryRecord] = []
    @Published private(set) var favoriteRecordIDs: Set<UUID> = []
    @Published var errorMessage: String?

    private let repository: HistoryRepository
    private let favoriteRecordIDsKey = "framemark.favoriteGenerationRecordIDs"
    private var revision: UInt64?
    private var recordsByProject: [UUID: [GenerationHistoryRecord]] = [:]
    private var updatesTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?

    init(repository: HistoryRepository = .shared) {
        self.repository = repository
        let storedIDs = UserDefaults.standard.stringArray(forKey: favoriteRecordIDsKey) ?? []
        favoriteRecordIDs = Set(storedIDs.compactMap(UUID.init(uuidString:)))
        updatesTask = Task { [weak self, repository] in
            let updates = await repository.updates()
            for await snapshot in updates {
                guard !Task.isCancelled else { return }
                self?.apply(snapshot)
            }
        }
        reload()
    }

    deinit {
        updatesTask?.cancel()
        reloadTask?.cancel()
    }

    func records(for projectID: UUID?) -> [GenerationHistoryRecord] {
        guard let projectID else { return records }
        return recordsByProject[projectID] ?? []
    }

    func count(for projectID: UUID?) -> Int { records(for: projectID).count }

    func delete(at offsets: IndexSet) {
        delete(recordsWithIDs: offsets.compactMap { records.indices.contains($0) ? records[$0].id : nil })
    }

    func delete(recordsWithIDs ids: [UUID]) {
        Task {
            do {
                try await repository.delete(ids: Set(ids))
                try await refresh()
            } catch { errorMessage = "删除未完成：\(error.localizedDescription)" }
        }
    }

    func reassignRecords(from source: UUID, to destination: UUID) async throws {
        try await repository.reassign(from: source, to: destination)
        try await refresh()
    }

    func reload() {
        guard reloadTask == nil else { return }
        reloadTask = Task {
            defer { reloadTask = nil }
            do { try await refresh() }
            catch { errorMessage = "无法读取历史记录：\(error.localizedDescription)" }
        }
    }

    func refresh() async throws {
        let snapshot = try await repository.snapshot()
        try Task.checkCancellation()
        apply(snapshot)
    }

    private func apply(_ snapshot: HistorySnapshot) {
        if let revision, snapshot.revision <= revision { return }
        revision = snapshot.revision
        recordsByProject = snapshot.recordsByProject
        records = snapshot.records
        let surviving = Set(snapshot.records.map(\.id))
        let nextFavorites = favoriteRecordIDs.intersection(surviving)
        if nextFavorites != favoriteRecordIDs {
            favoriteRecordIDs = nextFavorites
            saveFavorites()
        }
        errorMessage = nil
    }

    func isFavorite(_ recordID: UUID) -> Bool { favoriteRecordIDs.contains(recordID) }

    func toggleFavorite(recordID: UUID) {
        if favoriteRecordIDs.contains(recordID) { favoriteRecordIDs.remove(recordID) }
        else { favoriteRecordIDs.insert(recordID) }
        saveFavorites()
    }

    private func saveFavorites() {
        UserDefaults.standard.set(favoriteRecordIDs.map(\.uuidString).sorted(), forKey: favoriteRecordIDsKey)
    }
}
