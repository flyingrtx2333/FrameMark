import Foundation
import Testing
@testable import FrameMarkCore

private struct DraftFixture {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-draft-test-\(UUID())")
    let project = UUID()
    var directory: URL { root.appendingPathComponent("Workspace Drafts").appendingPathComponent(project.uuidString) }
    var manifestURL: URL { directory.appendingPathComponent("workspace.json") }
    func cleanup() { try? FileManager.default.removeItem(at: root) }
    func write(_ object: [String: Any]) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: object, options: .sortedKeys).write(to: manifestURL)
    }
    func object() -> [String: Any] {
        ["idea": "original", "optimizedPrompt": "", "images": [], "audios": [], "promptWorkflowVersion": 2,
         "durationSeconds": 5, "aspectRatio": "9:16", "megapixels": 0.3, "referenceMode": "match",
         "useLightningLoRA": false, "showingPromptDetails": false]
    }
    func snapshot(revision: Int = 1, idea: String = "edited") -> WorkspaceSnapshot {
        WorkspaceSnapshot(projectID: project, revision: revision, idea: idea, optimizedPrompt: "", images: [],
                          durationSeconds: 5, aspectRatio: "9:16", megapixels: 0.3, referenceMode: "match",
                          useLightningLoRA: false, showingPromptDetails: false)
    }
}

@Test func newWorkspaceRequiresSuccessfulMissingLoadBeforeSaving() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    let repo = WorkspaceRepository(baseDirectory: f.root)
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot()) }
    guard case .missing = await repo.load(projectID: f.project) else { Issue.record("Expected missing"); return }
    try await repo.save(f.snapshot())
    guard case let .ready(draft) = await repo.load(projectID: f.project) else { Issue.record("Expected ready"); return }
    #expect(draft.idea == "edited")
}

@Test func corruptDraftIsNeverReplacedWithBlank() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    try f.write(f.object())
    let bad = Data("{broken".utf8)
    try bad.write(to: f.manifestURL)
    let repo = WorkspaceRepository(baseDirectory: f.root)
    guard case .failed = await repo.load(projectID: f.project) else { Issue.record("Corrupt draft treated as empty"); return }
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot()) }
    #expect(try Data(contentsOf: f.manifestURL) == bad)
}

@Test func missingImageReturnsReadOnlyPartialDraft() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    var original = f.object()
    original["images"] = [["id": UUID().uuidString, "fileName": "missing.jpg"]]
    try f.write(original)
    let bytes = try Data(contentsOf: f.manifestURL)
    let repo = WorkspaceRepository(baseDirectory: f.root)
    guard case let .partial(draft, issues) = await repo.load(projectID: f.project) else { Issue.record("Missing asset was ignored"); return }
    #expect(draft.idea == "original" && issues.count == 1)
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot()) }
    #expect(try Data(contentsOf: f.manifestURL) == bytes)
}

@Test func legacyAudioAndUnknownFieldsSurviveEditingAndRestart() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    var original = f.object()
    original["futureExtension"] = ["retain": [1, 2, 3]]
    let audio: [[String: Any]] = [["id": UUID().uuidString, "fileName": "audio-legacy.m4a", "displayName": "旧音频",
                                 "fileExtension": "m4a", "contentType": "audio/mp4", "futureAudioField": "keep"]]
    original["audios"] = audio
    try f.write(original)
    let audioURL = f.directory.appendingPathComponent("audio-legacy.m4a")
    let audioBytes = Data("legacy audio fixture".utf8)
    try audioBytes.write(to: audioURL)
    let repo = WorkspaceRepository(baseDirectory: f.root)
    #expect(await repo.load(projectID: f.project).permitsSaving)
    try await repo.save(f.snapshot())
    let result = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: f.manifestURL)) as? NSDictionary)
    #expect(result["audios"] as? NSArray == audio as NSArray)
    #expect(result["futureExtension"] as? NSDictionary == original["futureExtension"] as? NSDictionary)
    #expect(try Data(contentsOf: audioURL) == audioBytes)
    let reopened = WorkspaceRepository(baseDirectory: f.root)
    guard case let .ready(draft) = await reopened.load(projectID: f.project) else { Issue.record("Reopen failed"); return }
    #expect(draft.audios.count == 1 && draft.idea == "edited")
}

@Test func externalDraftMutationBlocksStaleSave() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    try f.write(f.object())
    let repo = WorkspaceRepository(baseDirectory: f.root)
    #expect(await repo.load(projectID: f.project).permitsSaving)
    var changed = f.object(); changed["idea"] = "external"
    try f.write(changed)
    let bytes = try Data(contentsOf: f.manifestURL)
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot()) }
    #expect(try Data(contentsOf: f.manifestURL) == bytes)
}

@Test func failedDraftWritePreservesOriginalAndCanRetry() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    try f.write(f.object())
    let bytes = try Data(contentsOf: f.manifestURL)
    let repo = WorkspaceRepository(baseDirectory: f.root, writer: { _, _ in throw CocoaError(.fileWriteOutOfSpace) })
    #expect(await repo.load(projectID: f.project).permitsSaving)
    await #expect(throws: CocoaError.self) { try await repo.save(f.snapshot()) }
    #expect(try Data(contentsOf: f.manifestURL) == bytes)
    let reopened = WorkspaceRepository(baseDirectory: f.root)
    #expect(await reopened.load(projectID: f.project).permitsSaving)
    try await reopened.save(f.snapshot())
}

@Test func orphanedAssetsAndFutureVersionsDoNotGrantWritePermission() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    try FileManager.default.createDirectory(at: f.directory, withIntermediateDirectories: true)
    try Data([1]).write(to: f.directory.appendingPathComponent("audio-orphan.m4a"))
    let repo = WorkspaceRepository(baseDirectory: f.root)
    #expect(!(await repo.load(projectID: f.project)).permitsSaving)
    var original = f.object(); original["promptWorkflowVersion"] = 99
    try f.write(original)
    #expect(!(await repo.load(projectID: f.project)).permitsSaving)
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot()) }
}

@Test func perProjectRevisionsAndArchiveRejectLateWrites() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    let repo = WorkspaceRepository(baseDirectory: f.root)
    #expect(await repo.load(projectID: f.project).permitsSaving)
    try await repo.save(f.snapshot(revision: 2, idea: "newer"))
    try await repo.save(f.snapshot(revision: 1, idea: "older"))
    guard case let .ready(value) = await repo.load(projectID: f.project) else { Issue.record("Load failed"); return }
    #expect(value.idea == "newer")
    try await repo.archive(projectID: f.project)
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot(revision: 3)) }
    #expect(!FileManager.default.fileExists(atPath: f.manifestURL.path))
    let archived = try FileManager.default.contentsOfDirectory(atPath: f.root.appendingPathComponent("Archived Drafts").path)
    #expect(archived.count == 1)
}

@Test func emptyFileAppearingAfterMissingLoadCannotBeOverwritten() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    let repo = WorkspaceRepository(baseDirectory: f.root)
    #expect(await repo.load(projectID: f.project).permitsSaving)
    try FileManager.default.createDirectory(at: f.directory, withIntermediateDirectories: true)
    try Data().write(to: f.manifestURL)
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot()) }
    #expect(try Data(contentsOf: f.manifestURL).isEmpty)
}

@Test func draftReadFailureAndSymlinkDoNotBecomeMissing() async throws {
    let f = DraftFixture(); defer { f.cleanup() }
    try FileManager.default.createDirectory(at: f.manifestURL, withIntermediateDirectories: true)
    let repo = WorkspaceRepository(baseDirectory: f.root)
    #expect(!(await repo.load(projectID: f.project)).permitsSaving)
    try FileManager.default.removeItem(at: f.manifestURL)
    let target = f.root.appendingPathComponent("unrelated.txt")
    try Data("keep".utf8).write(to: target)
    try FileManager.default.createSymbolicLink(at: f.manifestURL, withDestinationURL: target)
    #expect(!(await repo.load(projectID: f.project)).permitsSaving)
    await #expect(throws: WorkspaceRepositoryError.self) { try await repo.save(f.snapshot()) }
    #expect(try Data(contentsOf: target) == Data("keep".utf8))
}
