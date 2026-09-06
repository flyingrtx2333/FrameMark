import Combine
import Foundation

@MainActor
final class CreationWorkspaceStore: ObservableObject {
    @Published private(set) var errorMessage: String?
    private let repository: WorkspaceRepository
    private var nextSaveRevision = 0
    private var latestSave: Task<Void, Never>?

    init(repository: WorkspaceRepository = .shared) { self.repository = repository }

    func load(projectID: UUID?) async -> WorkspaceLoadResult {
        await latestSave?.value
        return await repository.load(projectID: projectID)
    }

    func archive(projectID: UUID) async throws {
        await latestSave?.value
        try await repository.archive(projectID: projectID)
    }

    func save(projectID: UUID?, idea: String, optimizedPrompt: String, images: [SelectedReferenceImage],
              durationSeconds: Int, aspectRatio: String, megapixels: Double, referenceMode: String,
              useLightningLoRA: Bool, showingPromptDetails: Bool) {
        nextSaveRevision &+= 1
        let snapshot = WorkspaceSnapshot(projectID: projectID, revision: nextSaveRevision,
            idea: idea, optimizedPrompt: optimizedPrompt,
            images: images.map { WorkspaceSnapshotImage(id: $0.id, data: $0.data) },
            durationSeconds: durationSeconds, aspectRatio: aspectRatio, megapixels: megapixels,
            referenceMode: referenceMode, useLightningLoRA: useLightningLoRA, showingPromptDetails: showingPromptDetails)
        let previous = latestSave
        latestSave = Task {
            await previous?.value
            do {
                try await repository.save(snapshot)
                errorMessage = nil
            } catch {
                // Surface failures; do not mark them as successfully saved or reset the editor.
                errorMessage = "草稿未保存：\(error.localizedDescription)"
            }
        }
    }
}
