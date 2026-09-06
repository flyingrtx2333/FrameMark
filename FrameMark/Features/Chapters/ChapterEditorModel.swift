import AVFoundation
import Combine
import PhotosUI
import SwiftUI

@MainActor
final class ChapterEditorModel: ObservableObject {
    @Published private(set) var draft: LifeChapter
    @Published private(set) var thumbnails: [UUID: UIImage] = [:]
    @Published private(set) var importing = false
    @Published private(set) var exporting = false
    @Published private(set) var progress: Double = 0
    @Published private(set) var exportedURL: URL?
    @Published private(set) var saveMessage = "已保存到本机"
    @Published var errorMessage: String?
    private let repository: ChapterRepository
    let renderer = ChapterMovieRenderer()
    private var editVersion = 0
    private var savedVersion = 0
    private var saveTask: Task<Bool, Never>?
    private var debounce: Task<Void, Never>?
    private var exportTask: Task<Void, Never>?
    private var voicePlayer: AVAudioPlayer?
    private var voicePlaybackTask: Task<Void, Never>?
    @Published private(set) var playingVoice = false
    var busy: Bool { importing || exporting }
    var hasUnsavedChanges: Bool { editVersion != savedVersion }
    var timeline: ChapterTimeline? { try? ChapterPlanner.make(draft) }

    init(draft: LifeChapter, repository: ChapterRepository = .shared) { self.draft = draft; self.repository = repository }

    func update(_ change: (inout LifeChapter) -> Void) {
        guard !exporting else { return }
        var next = draft; change(&next)
        guard next != draft else { return }
        let retainedPhotoIDs = Set(next.photos.map(\.id))
        thumbnails = thumbnails.filter { retainedPhotoIDs.contains($0.key) }
        draft = next; editVersion += 1; exportedURL = nil; saveMessage = "尚未保存"
        debounce?.cancel()
        debounce = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            guard let self else { return }
            self.debounce = nil
            _ = await self.flush()
        }
    }

    func text(_ key: WritableKeyPath<LifeChapter, String>, limit: Int) -> Binding<String> {
        Binding(get: { self.draft[keyPath: key] }, set: { text in self.update { $0[keyPath: key] = String(text.prefix(limit)) } })
    }

    func flush() async -> Bool {
        debounce?.cancel(); debounce = nil
        if let saveTask { return await saveTask.value }
        let task = Task { () -> Bool in
            while savedVersion != editVersion {
                let version = editVersion, snapshot = draft
                saveMessage = "保存中…"
                do {
                    let saved = try await repository.save(snapshot, expectedRevision: snapshot.revision)
                    draft.revision = saved.revision; draft.updatedAt = saved.updatedAt
                    savedVersion = version; saveMessage = "已保存到本机"
                } catch {
                    saveMessage = "保存失败，内容仍在当前页面"
                    errorMessage = error.localizedDescription
                    return false
                }
            }
            return true
        }
        saveTask = task
        let result = await task.value
        saveTask = nil
        return result
    }

    func loadAssets() async {
        let loadingVersion = editVersion
        for photo in draft.photos {
            do {
                let data = try await repository.thumbnail(photo, id: draft.id)
                thumbnails[photo.id] = UIImage(data: data)
            } catch { errorMessage = "部分照片无法读取，原章节未被清空。" }
        }
        do {
            let url = try await repository.currentExport(id: draft.id)
            if loadingVersion == editVersion { exportedURL = url }
        }
        catch { errorMessage = "上次导出记录无法读取；章节与照片未改动。" }
    }

    func importPhotos(_ items: [PhotosPickerItem]) async {
        guard !busy else { return }
        importing = true
        defer { importing = false }
        for item in items.prefix(max(0, 12 - draft.photos.count)) {
            do {
                try Task.checkCancellation()
                guard let data = try await item.loadTransferable(type: Data.self) else { throw ChapterError.invalidImage }
                let photo = try await repository.importPhoto(data, id: draft.id)
                let preview = try await repository.thumbnail(photo, id: draft.id)
                thumbnails[photo.id] = UIImage(data: preview)
                update { $0.photos.append(photo) }
                guard await flush() else { return }
            } catch is CancellationError { return }
            catch { errorMessage = error.localizedDescription }
        }
    }

    func importVoice(_ url: URL) async {
        guard !busy else { return }
        importing = true; stopVoice()
        defer { importing = false }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let suffix = url.pathExtension
            // File I/O is performed off the main actor, while the scoped URL remains open.
            let bytes = try await Task.detached(priority: .utility) {
                let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
                guard values.isRegularFile == true, (values.fileSize ?? Int.max) <= 25 * 1_024 * 1_024 else { throw ChapterError.invalidVoice }
                return try Data(contentsOf: url)
            }.value
            let voice = try await repository.importVoice(bytes, extension: suffix, id: draft.id)
            update { $0.voice = voice }
            _ = await flush()
        } catch { errorMessage = error.localizedDescription }
    }

    func playVoice() async {
        if playingVoice { stopVoice(); return }
        guard let voice = draft.voice else { return }
        do {
            let url = try await repository.assetURL(voice.fileName, id: draft.id)
            let player = try AVAudioPlayer(contentsOf: url)
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
            try AVAudioSession.sharedInstance().setActive(true)
            voicePlayer = player; playingVoice = player.play()
            voicePlaybackTask = Task { [weak self] in
                while self?.voicePlayer?.isPlaying == true {
                    do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                }
                self?.stopVoice()
            }
        } catch { errorMessage = error.localizedDescription }
    }
    func stopVoice() {
        voicePlaybackTask?.cancel(); voicePlaybackTask = nil
        voicePlayer?.stop(); voicePlayer = nil; playingVoice = false
    }

    func startExport() {
        guard !busy, draft.missingRequirements.isEmpty else { return }
        stopVoice(); exporting = true; progress = 0; errorMessage = nil
        exportTask = Task {
            defer { exporting = false; exportTask = nil }
            guard await flush() else { return }
            let snapshot = draft
            do {
                try Task.checkCancellation()
                let directory = try await repository.assetDirectory(id: snapshot.id)
                let output = try await repository.newExportURL(id: snapshot.id)
                let duration = try await renderer.export(draft: snapshot, assets: directory, destination: output) { value in
                    await MainActor.run { self.progress = value }
                }
                try await repository.recordExport(ChapterExportReceipt(revision: snapshot.revision,
                    fileName: output.lastPathComponent, duration: duration), id: snapshot.id)
                exportedURL = output
            } catch is CancellationError {
                errorMessage = "已取消导出，章节仍在本机。"
            } catch { errorMessage = error.localizedDescription }
        }
    }
    func cancelExport() { exportTask?.cancel() }
    func leftForeground() { stopVoice(); cancelExport(); Task { _ = await flush() } }
}
