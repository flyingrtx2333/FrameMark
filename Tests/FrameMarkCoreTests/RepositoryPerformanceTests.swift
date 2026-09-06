import Foundation
import Testing
@testable import FrameMarkCore

@Test func historySnapshotsReuseRevisionAndProjectIndex() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-projection-test-\(UUID())")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let source = root.appendingPathComponent("fixture.mp4")
    try Data("fixture video".utf8).write(to: source)
    let project = UUID(), other = UUID()
    let repository = HistoryRepository(directory: root.appendingPathComponent("history"))
    let record = GenerationHistoryRecord(id: UUID(), createdAt: .now, prompt: "test", durationSeconds: 5,
        aspectRatio: "9:16", megapixels: 0.3, referenceMode: "match", useLightningLoRA: false,
        taskID: "one", projectID: project, remoteVideoURL: URL(string: "https://example.invalid/test.mp4")!)
    let saved = try await repository.upsert(record, downloadedVideoURL: source)
    let snapshot = try await repository.snapshot()
    #expect(snapshot.recordsByProject[project] == [saved])
    for _ in 0..<100 { #expect(try await repository.snapshot().revision == snapshot.revision) }
    try await repository.reassign(from: project, to: project)
    try await repository.reassign(from: UUID(), to: other)
    #expect(try await repository.snapshot().revision == snapshot.revision)
    try await repository.reassign(from: project, to: other)
    #expect(try await repository.snapshot().recordsByProject[project] == nil)
    #expect(try await repository.snapshot().recordsByProject[other]?.count == 1)
    #expect(try await repository.record(taskID: "one")?.projectID == other)
    try await repository.delete(ids: [saved.id])
    #expect(try await repository.snapshot().recordsByProject.isEmpty)
}

@Test func ownedStagedVideoMovesWithoutDuplicatingFileContents() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-move-test-\(UUID())")
    let staged = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-output-\(UUID()).mp4")
    defer {
        try? FileManager.default.removeItem(at: root)
        try? FileManager.default.removeItem(at: staged)
    }
    try Data("fixture video".utf8).write(to: staged)
    let before = try FileManager.default.attributesOfItem(atPath: staged.path)[.systemFileNumber] as? NSNumber
    let repository = HistoryRepository(directory: root)
    let record = GenerationHistoryRecord(id: UUID(), createdAt: .now, prompt: "test", durationSeconds: 5,
        aspectRatio: "9:16", megapixels: 0.3, referenceMode: "match", useLightningLoRA: false,
        taskID: "move", projectID: nil, remoteVideoURL: URL(string: "https://example.invalid/test.mp4")!)
    let saved = try await repository.upsert(record, downloadedVideoURL: staged)
    let name = try #require(saved.cachedVideoFileName)
    let destination = try #require(GenerationHistoryStorage.videoURL(fileName: name, baseDirectory: root))
    let after = try FileManager.default.attributesOfItem(atPath: destination.path)[.systemFileNumber] as? NSNumber
    #expect(before != nil && before == after)
    #expect(!FileManager.default.fileExists(atPath: staged.path))
    #expect(try Data(contentsOf: destination) == Data("fixture video".utf8))
}
