import CryptoKit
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

enum WorkspaceLoadResult: Sendable {
    case missing
    case ready(RestoredCreationWorkspace)
    case partial(RestoredCreationWorkspace, issues: [String])
    case failed(String)

    var permitsSaving: Bool {
        switch self { case .missing, .ready: true; case .partial, .failed: false }
    }
}

struct WorkspaceSnapshotImage: Sendable {
    let id: UUID
    let data: Data
}

/// This editor owns image/prompt fields only. Legacy audio and unknown JSON fields are retained.
struct WorkspaceSnapshot: Sendable {
    let projectID: UUID?
    let revision: Int
    let idea: String
    let optimizedPrompt: String
    let images: [WorkspaceSnapshotImage]
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let showingPromptDetails: Bool
}

enum WorkspaceRepositoryError: LocalizedError {
    case readOnly, changedOnDisk, unsafePath, unsupportedVersion, invalidManifest, archived

    var errorDescription: String? {
        switch self {
        case .readOnly: "草稿尚未完整恢复，已阻止自动覆盖。请重试读取，或新建项目。"
        case .changedOnDisk: "草稿文件已在其他位置变化，已阻止覆盖，请重新读取。"
        case .unsafePath: "草稿包含无效素材路径，已停止读取或保存。"
        case .unsupportedVersion: "草稿版本较新，请更新 App，原文件已保留。"
        case .invalidManifest: "草稿内容损坏，原文件已保留，未创建空白替代。"
        case .archived: "此项目草稿已经归档，不能由迟到的保存请求重新创建。"
        }
    }
}

/// All read/validate/commit operations are synchronous within one actor transaction.
/// A successful load grants write access to those exact bytes, not to arbitrary later files.
actor WorkspaceRepository {
    static let shared = WorkspaceRepository()
    typealias Writer = @Sendable (Data, URL) throws -> Void
    private let base: URL
    private let writer: Writer
    private struct Grant { let bytes: Data? }
    private var grants: [String: Grant] = [:] // nil bytes distinguish no file from an empty, corrupt file.
    private var savedRevisions: [String: Int] = [:]
    private var archivedProjects: Set<UUID> = []

    init(baseDirectory: URL = GenerationHistoryStorage.baseDirectory,
         writer: @escaping Writer = { data, url in try data.write(to: url, options: .atomic) }) {
        base = baseDirectory
        self.writer = writer
    }

    func load(projectID: UUID?) -> WorkspaceLoadResult {
        let key = identifier(projectID)
        grants.removeValue(forKey: key)
        do {
            if let projectID, archivedProjects.contains(projectID) { throw WorkspaceRepositoryError.archived }
            let directory = directory(projectID)
            try validateDirectory(directory)
            guard let bytes = try manifestBytes(in: directory) else {
                // A directory with orphaned assets is recoverable evidence, not a new empty workspace.
                if FileManager.default.fileExists(atPath: directory.path),
                   try FileManager.default.contentsOfDirectory(atPath: directory.path).contains(where: { $0 != ".DS_Store" }) {
                    throw WorkspaceRepositoryError.invalidManifest
                }
                grants[key] = Grant(bytes: nil)
                return .missing
            }
            let manifest = try decode(bytes)
            var issues: [String] = []
            var images: [RestoredWorkspaceImage] = []
            for image in manifest.images {
                do {
                    let data = try Data(contentsOf: assetURL(image.fileName, in: directory))
                    guard let preview = ImageDownsampler.jpeg(from: data, maximumPixels: MediaImagePolicy.referencePreviewPixels, quality: 0.82) else {
                        throw WorkspaceRepositoryError.invalidManifest
                    }
                    images.append(RestoredWorkspaceImage(id: image.id, data: data, thumbnailData: preview))
                } catch { issues.append("参考图 \(image.id.uuidString.prefix(8)) 无法读取") }
            }
            var audios: [RestoredWorkspaceAudio] = []
            for audio in manifest.audios {
                do {
                    let data = try Data(contentsOf: assetURL(audio.fileName, in: directory))
                    guard !data.isEmpty else { throw WorkspaceRepositoryError.invalidManifest }
                    audios.append(RestoredWorkspaceAudio(id: audio.id, data: data, fileName: audio.displayName,
                                                        fileExtension: audio.fileExtension, contentType: audio.contentType))
                } catch { issues.append("旧音频 \(audio.id.uuidString.prefix(8)) 无法读取") }
            }
            let restored = RestoredCreationWorkspace(
                idea: manifest.idea, optimizedPrompt: manifest.optimizedPrompt,
                promptWorkflowVersion: manifest.promptWorkflowVersion ?? 1, images: images, audios: audios,
                durationSeconds: manifest.durationSeconds, aspectRatio: manifest.aspectRatio,
                megapixels: manifest.megapixels, referenceMode: manifest.referenceMode,
                useLightningLoRA: manifest.useLightningLoRA, showingPromptDetails: manifest.showingPromptDetails)
            guard issues.isEmpty else { return .partial(restored, issues: issues) }
            grants[key] = Grant(bytes: bytes)
            return .ready(restored)
        } catch { return .failed(error.localizedDescription) }
    }

    func save(_ snapshot: WorkspaceSnapshot) throws {
        let key = identifier(snapshot.projectID)
        if let id = snapshot.projectID, archivedProjects.contains(id) { throw WorkspaceRepositoryError.archived }
        guard let expected = grants[key] else { throw WorkspaceRepositoryError.readOnly }
        guard snapshot.revision > savedRevisions[key, default: -1] else { return }
        let directory = directory(snapshot.projectID)
        try validateDirectory(directory)
        let bytesOnDisk = try manifestBytes(in: directory)
        guard bytesOnDisk == expected.bytes else {
            grants.removeValue(forKey: key)
            throw WorkspaceRepositoryError.changedOnDisk
        }
        let current = bytesOnDisk ?? Data()
        guard Set(snapshot.images.map(\.id)).count == snapshot.images.count,
              snapshot.megapixels.isFinite, snapshot.durationSeconds > 0 else { throw WorkspaceRepositoryError.invalidManifest }
        // Merge only owned fields into the existing JSON object; audio/extension fields are not round-tripped through Codable.
        var object: [String: Any]
        if current.isEmpty {
            object = ["audios": []]
        } else {
            _ = try decode(current)
            guard let existing = try JSONSerialization.jsonObject(with: current) as? [String: Any] else { throw WorkspaceRepositoryError.invalidManifest }
            object = existing
        }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var created: [URL] = []
        do {
            var files: [[String: Any]] = []
            for image in snapshot.images {
                let hash = SHA256.hash(data: image.data).map { String(format: "%02x", $0) }.joined()
                let name = "image-\(image.id.uuidString)-\(hash.prefix(16)).jpg"
                let url = try assetURL(name, in: directory)
                if !FileManager.default.fileExists(atPath: url.path) {
                    try image.data.write(to: url, options: .atomic)
                    created.append(url)
                }
                files.append(["id": image.id.uuidString, "fileName": name])
            }
            object["idea"] = snapshot.idea
            object["optimizedPrompt"] = snapshot.optimizedPrompt
            object["promptWorkflowVersion"] = 2
            object["images"] = files
            object["durationSeconds"] = snapshot.durationSeconds
            object["aspectRatio"] = snapshot.aspectRatio
            object["megapixels"] = snapshot.megapixels
            object["referenceMode"] = snapshot.referenceMode
            object["useLightningLoRA"] = snapshot.useLightningLoRA
            object["showingPromptDetails"] = snapshot.showingPromptDetails
            let bytes = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
            try writer(bytes, directory.appendingPathComponent("workspace.json"))
            grants[key] = Grant(bytes: bytes)
            savedRevisions[key] = snapshot.revision
            // Intentionally retain unreferenced older assets. A damaged/older manifest may still need them.
            // No broad image-/audio- prefix deletion occurs during autosave.
        } catch {
            for file in created { try? FileManager.default.removeItem(at: file) }
            throw error
        }
    }

    func archive(projectID: UUID) throws {
        let source = directory(projectID)
        try validateDirectory(source)
        if FileManager.default.fileExists(atPath: source.path) {
            let root = base.appendingPathComponent("Archived Drafts", isDirectory: true)
            try validateDirectory(root)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: source, to: root.appendingPathComponent("\(projectID)-\(UUID())", isDirectory: true))
        }
        archivedProjects.insert(projectID)
        grants.removeValue(forKey: identifier(projectID))
    }

    private func identifier(_ id: UUID?) -> String { id?.uuidString ?? "default" }
    private func directory(_ id: UUID?) -> URL {
        base.appendingPathComponent("Workspace Drafts", isDirectory: true).appendingPathComponent(identifier(id), isDirectory: true)
    }

    private func validateDirectory(_ url: URL) throws {
        var current = url.standardizedFileURL
        let stop = base.deletingLastPathComponent().standardizedFileURL
        while current != stop {
            if (try? current.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true { throw WorkspaceRepositoryError.unsafePath }
            let parent = current.deletingLastPathComponent()
            guard parent != current else { throw WorkspaceRepositoryError.unsafePath }
            current = parent
        }
    }

    private func assetURL(_ name: String, in directory: URL) throws -> URL {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\\"), !name.contains("\0") else {
            throw WorkspaceRepositoryError.unsafePath
        }
        let url = directory.appendingPathComponent(name)
        if (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true { throw WorkspaceRepositoryError.unsafePath }
        return url
    }

    private func manifestBytes(in directory: URL) throws -> Data? {
        let url = try assetURL("workspace.json", in: directory)
        do { return try Data(contentsOf: url) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
    }

    private func decode(_ bytes: Data) throws -> Manifest {
        let manifest = try JSONDecoder().decode(Manifest.self, from: bytes)
        guard (1...2).contains(manifest.promptWorkflowVersion ?? 1) else { throw WorkspaceRepositoryError.unsupportedVersion }
        guard Set(manifest.images.map(\.id)).count == manifest.images.count,
              Set(manifest.audios.map(\.id)).count == manifest.audios.count else { throw WorkspaceRepositoryError.invalidManifest }
        return manifest
    }

    private struct Manifest: Decodable {
        let idea: String
        let optimizedPrompt: String
        let promptWorkflowVersion: Int?
        let images: [ImageFile]
        let audios: [AudioFile]
        let durationSeconds: Int
        let aspectRatio: String
        let megapixels: Double
        let referenceMode: String
        let useLightningLoRA: Bool
        let showingPromptDetails: Bool
    }
    private struct ImageFile: Decodable { let id: UUID; let fileName: String }
    private struct AudioFile: Decodable {
        let id: UUID
        let fileName: String
        let displayName: String
        let fileExtension: String
        let contentType: String
    }
}
