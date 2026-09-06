import Foundation

struct RestoredWorkspaceImage: Sendable {
    let id: UUID
    let data: Data
    let thumbnailData: Data
}

struct RestoredWorkspaceAudio: Sendable {
    let id: UUID
    let data: Data
    let fileName: String
    let fileExtension: String
    let contentType: String
}

struct RestoredCreationWorkspace: Sendable {
    let idea: String
    let optimizedPrompt: String
    let promptWorkflowVersion: Int
    let images: [RestoredWorkspaceImage]
    let audios: [RestoredWorkspaceAudio]
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let showingPromptDetails: Bool
}

@MainActor
final class CreationWorkspaceStore: ObservableObject {
    private var nextSaveRevision = 0
    private var latestSave: Task<Void, Never>?

    func load(projectID: UUID?) async -> RestoredCreationWorkspace? {
        await latestSave?.value
        return await WorkspacePersistence.shared.load(projectID: projectID)
    }

    func archive(projectID: UUID) async throws {
        await latestSave?.value
        try await WorkspacePersistence.shared.archive(projectID: projectID)
    }

    nonisolated fileprivate static func loadFromDisk(projectID: UUID?) -> RestoredCreationWorkspace? {
        let directory = workspaceDirectory(for: projectID)
        let manifestURL = directory.appendingPathComponent("workspace.json")
        guard let data = try? Data(contentsOf: manifestURL),
              let manifest = try? JSONDecoder().decode(WorkspaceManifest.self, from: data)
        else { return nil }

        let images: [RestoredWorkspaceImage] = manifest.images.compactMap { file -> RestoredWorkspaceImage? in
            guard let data = try? Data(contentsOf: directory.appendingPathComponent(file.fileName)),
                  let thumbnail = ReferenceImageProcessor.thumbnailData(from: data) else { return nil }
            return RestoredWorkspaceImage(id: file.id, data: data, thumbnailData: thumbnail)
        }
        let audios: [RestoredWorkspaceAudio] = manifest.audios.compactMap { file -> RestoredWorkspaceAudio? in
            guard let data = try? Data(contentsOf: directory.appendingPathComponent(file.fileName)) else { return nil }
            return RestoredWorkspaceAudio(
                id: file.id,
                data: data,
                fileName: file.displayName,
                fileExtension: file.fileExtension,
                contentType: file.contentType
            )
        }

        return RestoredCreationWorkspace(
            idea: manifest.idea,
            optimizedPrompt: manifest.optimizedPrompt,
            promptWorkflowVersion: manifest.promptWorkflowVersion ?? 1,
            images: images,
            audios: audios,
            durationSeconds: manifest.durationSeconds,
            aspectRatio: manifest.aspectRatio,
            megapixels: manifest.megapixels,
            referenceMode: manifest.referenceMode,
            useLightningLoRA: manifest.useLightningLoRA,
            showingPromptDetails: manifest.showingPromptDetails
        )
    }

    func save(
        projectID: UUID?,
        idea: String,
        optimizedPrompt: String,
        images: [SelectedReferenceImage],
        audios: [SelectedReferenceAudio],
        durationSeconds: Int,
        aspectRatio: String,
        megapixels: Double,
        referenceMode: String,
        useLightningLoRA: Bool,
        showingPromptDetails: Bool
    ) {
        nextSaveRevision &+= 1
        let snapshot = WorkspaceSnapshot(
            projectID: projectID,
            projectIdentifier: projectID?.uuidString ?? "default",
            revision: nextSaveRevision,
            idea: idea,
            optimizedPrompt: optimizedPrompt,
            images: images.map { WorkspaceSnapshotImage(id: $0.id, data: $0.data) },
            audios: audios.map {
                WorkspaceSnapshotAudio(
                    id: $0.id,
                    data: $0.data,
                    fileName: $0.fileName,
                    fileExtension: $0.fileExtension,
                    contentType: $0.contentType
                )
            },
            durationSeconds: durationSeconds,
            aspectRatio: aspectRatio,
            megapixels: megapixels,
            referenceMode: referenceMode,
            useLightningLoRA: useLightningLoRA,
            showingPromptDetails: showingPromptDetails
        )

        let previous = latestSave
        latestSave = Task {
            await previous?.value
            await WorkspacePersistence.shared.save(snapshot)
        }
    }

    nonisolated fileprivate static func workspaceDirectory(for projectID: UUID?) -> URL {
        let applicationSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let identifier = projectID?.uuidString ?? "default"
        return applicationSupport
            .appendingPathComponent("FrameMark", isDirectory: true)
            .appendingPathComponent("Workspace Drafts", isDirectory: true)
            .appendingPathComponent(identifier, isDirectory: true)
    }

}

private actor WorkspacePersistence {
    static let shared = WorkspacePersistence()
    private var archivedProjects: Set<UUID> = []

    func load(projectID: UUID?) -> RestoredCreationWorkspace? {
        CreationWorkspaceStore.loadFromDisk(projectID: projectID)
    }

    func archive(projectID: UUID) throws {
        let source = CreationWorkspaceStore.workspaceDirectory(for: projectID)
        if FileManager.default.fileExists(atPath: source.path) {
            let archiveRoot = source.deletingLastPathComponent().deletingLastPathComponent()
                .appendingPathComponent("Archived Drafts", isDirectory: true)
            try FileManager.default.createDirectory(at: archiveRoot, withIntermediateDirectories: true)
            let destination = archiveRoot.appendingPathComponent("\(projectID.uuidString)-\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.moveItem(at: source, to: destination)
        }
        archivedProjects.insert(projectID)
    }

    func save(_ snapshot: WorkspaceSnapshot) {
        if let projectID = snapshot.projectID, archivedProjects.contains(projectID) { return }
        guard snapshot.revision > savedRevisions[snapshot.projectIdentifier, default: -1] else { return }
        let directory = CreationWorkspaceStore.workspaceDirectory(for: snapshot.projectID)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

            let imageFiles = try snapshot.images.map { image -> WorkspaceImageFile in
                let fileName = "image-\(image.id.uuidString).jpg"
                let url = directory.appendingPathComponent(fileName)
                if !FileManager.default.fileExists(atPath: url.path) {
                    try image.data.write(to: url, options: .atomic)
                }
                return WorkspaceImageFile(id: image.id, fileName: fileName)
            }
            let audioFiles = try snapshot.audios.map { audio -> WorkspaceAudioFile in
                let safeExtension = audio.fileExtension.isEmpty ? "m4a" : audio.fileExtension
                let fileName = "audio-\(audio.id.uuidString).\(safeExtension)"
                let url = directory.appendingPathComponent(fileName)
                if !FileManager.default.fileExists(atPath: url.path) {
                    try audio.data.write(to: url, options: .atomic)
                }
                return WorkspaceAudioFile(
                    id: audio.id,
                    fileName: fileName,
                    displayName: audio.fileName,
                    fileExtension: safeExtension,
                    contentType: audio.contentType
                )
            }

            let manifest = WorkspaceManifest(
                idea: snapshot.idea,
                optimizedPrompt: snapshot.optimizedPrompt,
                promptWorkflowVersion: 2,
                images: imageFiles,
                audios: audioFiles,
                durationSeconds: snapshot.durationSeconds,
                aspectRatio: snapshot.aspectRatio,
                megapixels: snapshot.megapixels,
                referenceMode: snapshot.referenceMode,
                useLightningLoRA: snapshot.useLightningLoRA,
                showingPromptDetails: snapshot.showingPromptDetails
            )
            let manifestData = try encoder.encode(manifest)
            try manifestData.write(to: directory.appendingPathComponent("workspace.json"), options: .atomic)
            removeOrphanedAssets(in: directory, keeping: Set(imageFiles.map(\.fileName) + audioFiles.map(\.fileName) + ["workspace.json"]))
            savedRevisions[snapshot.projectIdentifier] = snapshot.revision
        } catch {
            NSLog("无法保存创作草稿：\(error.localizedDescription)")
        }
    }

    private func removeOrphanedAssets(in directory: URL, keeping fileNames: Set<String>) {
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return }
        for file in files where !fileNames.contains(file.lastPathComponent) {
            guard file.lastPathComponent.hasPrefix("image-") || file.lastPathComponent.hasPrefix("audio-") else { continue }
            try? FileManager.default.removeItem(at: file)
        }
    }

    private let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }()
    private var savedRevisions: [String: Int] = [:]

}

private struct WorkspaceSnapshot: Sendable {
    let projectID: UUID?
    let projectIdentifier: String
    let revision: Int
    let idea: String
    let optimizedPrompt: String
    let images: [WorkspaceSnapshotImage]
    let audios: [WorkspaceSnapshotAudio]
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let showingPromptDetails: Bool
}

private struct WorkspaceSnapshotImage: Sendable {
    let id: UUID
    let data: Data
}

private struct WorkspaceSnapshotAudio: Sendable {
    let id: UUID
    let data: Data
    let fileName: String
    let fileExtension: String
    let contentType: String
}

private struct WorkspaceManifest: Codable {
    let idea: String
    let optimizedPrompt: String
    let promptWorkflowVersion: Int?
    let images: [WorkspaceImageFile]
    let audios: [WorkspaceAudioFile]
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let showingPromptDetails: Bool
}

private struct WorkspaceImageFile: Codable {
    let id: UUID
    let fileName: String
}

private struct WorkspaceAudioFile: Codable {
    let id: UUID
    let fileName: String
    let displayName: String
    let fileExtension: String
    let contentType: String
}
