import Foundation
import Testing
@testable import FrameMarkCore

private struct Fixture: Sendable {
    let root: URL
    let source: URL
    var directory: URL { root.appendingPathComponent("history", isDirectory: true) }
    var index: URL { directory.appendingPathComponent("generation-history.json") }
    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-test-\(UUID())", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        source = root.appendingPathComponent("input.mp4")
        try Data("test-video-content".utf8).write(to: source)
    }
    func cleanup() { try? FileManager.default.removeItem(at: root) }
    func record(task: String = UUID().uuidString, project: UUID? = nil) -> GenerationHistoryRecord {
        GenerationHistoryRecord(id: UUID(), createdAt: Date(timeIntervalSince1970: 1_700_000_000),
            prompt: "Test", durationSeconds: 5, aspectRatio: "9:16 (Portrait Widescreen)", megapixels: 0.3,
            referenceMode: "match", useLightningLoRA: false, taskID: task, projectID: project,
            remoteVideoURL: URL(string: "https://example.invalid/view")!)
    }
    func videos() throws -> [URL] {
        try FileManager.default.contentsOfDirectory(at: directory.appendingPathComponent("Generated Videos"), includingPropertiesForKeys: nil)
    }
    func obstructIndex() throws {
        if FileManager.default.fileExists(atPath: index.path) { try FileManager.default.removeItem(at: index) }
        try FileManager.default.createDirectory(at: index, withIntermediateDirectories: true)
    }
}

private func expectFailure(_ operation: () async throws -> Void) async {
    var failed = false
    do { try await operation() } catch { failed = true }
    #expect(failed)
}

@Test func parsesWorkflowAspectRatio() {
    let cases: [(String, Double)] = [
        ("9:16 (Portrait Widescreen)", 0.5625), ("16:9 (Widescreen)", 16.0 / 9.0),
        ("9:16", 0.5625), ("invalid", 16.0 / 9.0)
    ]
    for (input, expected) in cases {
        #expect(abs(VideoAspectRatio(workflowValue: input).value - expected) < 0.000001)
    }
}

@Test func snapshotDoesNotFollowEditorMutations() {
    var images = [Data([1, 2, 3])]
    let project = UUID()
    let value = GenerationSubmissionSnapshot(projectID: project, prompt: "A", imageData: images,
        durationSeconds: 5, aspectRatio: "9:16", megapixels: 0.3, referenceMode: "match", useLightningLoRA: false, seed: 42)
    images[0].append(4)
    #expect(value.imageData[0] == Data([1, 2, 3]))
    #expect(value.projectID == project)
    #expect(value.prompt == "A")
}

@Test func rejectsUnsafeVideoPaths() {
    for name in ["../other.mp4", "a/b.mp4", "", ".", "..", "a\\b.mp4"] {
        #expect(GenerationHistoryStorage.videoURL(fileName: name) == nil)
    }
    #expect(GenerationHistoryStorage.videoURL(fileName: "video.mp4") != nil)
}

@Test func migratesLegacyArrayWithoutDiscardingRecords() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    let old = fixture.record()
    let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601
    try FileManager.default.createDirectory(at: fixture.directory, withIntermediateDirectories: true)
    try encoder.encode([old]).write(to: fixture.index)
    let repository = HistoryRepository(directory: fixture.directory)
    #expect(try await repository.snapshot().records == [old])
    let new = try await repository.upsert(fixture.record(), downloadedVideoURL: fixture.source)
    let reopened = HistoryRepository(directory: fixture.directory)
    let restored = try await reopened.snapshot().records
    #expect(restored.count == 2)
    #expect(restored.contains { $0.id == new.id })
    #expect(restored.contains { $0.id == old.id })
    let backup = fixture.directory.appendingPathComponent("generation-history-legacy.json")
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    #expect(try decoder.decode([GenerationHistoryRecord].self, from: Data(contentsOf: backup)) == [old])
}

@Test func concurrentSameTaskCommitsExactlyOnce() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    let repository = HistoryRepository(directory: fixture.directory)
    let ids = try await withThrowingTaskGroup(of: UUID.self) { group in
        for _ in 0..<24 {
            group.addTask {
                try await repository.upsert(fixture.record(task: "same-task"), downloadedVideoURL: fixture.source).id
            }
        }
        var ids: Set<UUID> = []
        for try await id in group { ids.insert(id) }
        return ids
    }
    #expect(ids.count == 1)
    #expect(try await repository.snapshot().records.count == 1)
    #expect(try fixture.videos().count == 1)
}

@Test func concurrentDistinctTasksAreNotLost() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    let repository = HistoryRepository(directory: fixture.directory)
    try await withThrowingTaskGroup(of: Void.self) { group in
        for index in 0..<24 {
            group.addTask { _ = try await repository.upsert(fixture.record(task: "task-\(index)"), downloadedVideoURL: fixture.source) }
        }
        try await group.waitForAll()
    }
    #expect(try await repository.snapshot().records.count == 24)
    #expect(try fixture.videos().count == 24)
}

@Test func deletedTaskCannotBeResurrectedEvenAfterRestart() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    let repository = HistoryRepository(directory: fixture.directory)
    let record = try await repository.upsert(fixture.record(task: "deleted"), downloadedVideoURL: fixture.source)
    try await repository.delete(ids: [record.id])
    let reopened = HistoryRepository(directory: fixture.directory)
    await expectFailure { _ = try await reopened.upsert(fixture.record(task: "deleted"), downloadedVideoURL: fixture.source) }
    #expect(try await reopened.snapshot().records.isEmpty)
    #expect(try fixture.videos().isEmpty)
}

@Test func failedIndexCommitDoesNotPublishSuccessOrLeaveNewVideo() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    let repository = HistoryRepository(directory: fixture.directory)
    let first = try await repository.upsert(fixture.record(), downloadedVideoURL: fixture.source)
    let before = try await repository.snapshot()
    try fixture.obstructIndex()
    await expectFailure { _ = try await repository.upsert(fixture.record(), downloadedVideoURL: fixture.source) }
    let after = try await repository.snapshot()
    #expect(after.revision == before.revision)
    #expect(after.records == [first])
    #expect(try fixture.videos().count == 1)
}

@Test func failedDeletePreservesVideoAndMemory() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    let repository = HistoryRepository(directory: fixture.directory)
    let record = try await repository.upsert(fixture.record(), downloadedVideoURL: fixture.source)
    try fixture.obstructIndex()
    await expectFailure { try await repository.delete(ids: [record.id]) }
    #expect(try await repository.snapshot().records == [record])
    #expect(try fixture.videos().count == 1)
}

@Test func corruptHistoryIsNotSilentlyOverwritten() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    try FileManager.default.createDirectory(at: fixture.directory, withIntermediateDirectories: true)
    let corrupt = Data("not valid JSON".utf8)
    try corrupt.write(to: fixture.index)
    let repository = HistoryRepository(directory: fixture.directory)
    await expectFailure { _ = try await repository.upsert(fixture.record(), downloadedVideoURL: fixture.source) }
    #expect(try Data(contentsOf: fixture.index) == corrupt)
}

@Test func projectReassignmentKeepsUnrelatedRecords() async throws {
    let fixture = try Fixture(); defer { fixture.cleanup() }
    let repository = HistoryRepository(directory: fixture.directory)
    let source = UUID(), destination = UUID(), other = UUID()
    let moved = try await repository.upsert(fixture.record(project: source), downloadedVideoURL: fixture.source)
    let untouched = try await repository.upsert(fixture.record(project: other), downloadedVideoURL: fixture.source)
    try await repository.reassign(from: source, to: destination)
    #expect(try await repository.record(taskID: moved.taskID)?.projectID == destination)
    #expect(try await repository.record(taskID: untouched.taskID)?.projectID == other)
}

@Test func parserPrefersMP4AndSkipsReferenceImages() throws {
    let data = Data(#"{"task":{"status":{"completed":true},"outputs":{"1":{"images":[{"filename":"reference.png"}]},"92":{"images":[{"filename":"result.mp4","subfolder":"video"}]}}}}"#.utf8)
    #expect(try ComfyHistoryParser.output(data: data, promptID: "task")?.filename == "result.mp4")
}

@Test(arguments: [
    #"{"task":{"status":{"status_str":"error"}}}"#,
    #"{"task":{"status":{"messages":[["execution_interrupted",{}]]}}}"#,
    #"{"task":{"status":{"completed":true},"outputs":{}}}"#
])
func parserRecognizesTerminalFailures(json: String) {
    #expect(throws: ComfyUIError.self) { try ComfyHistoryParser.output(data: Data(json.utf8), promptID: "task") }
}

@Test func missingHistoryIsStillPending() throws {
    #expect(try ComfyHistoryParser.output(data: Data("{}".utf8), promptID: "task") == nil)
}
