import Foundation
import Testing
@testable import FrameMarkCore

@MainActor
private final class GenerationProbe {
    let suite = "framemark-generation-tests-\(UUID())"
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-generation-test-\(UUID())")
    var defaults: UserDefaults { UserDefaults(suiteName: suite)! }
    var journal: GenerationJournal { GenerationJournal(defaults: defaults) }
    var repository: HistoryRepository
    var queueCalls = 0, outputCalls = 0, downloads = 0, refreshes = 0, completions = 0
    var queueError: Error?
    var uploadError: Error?
    var outputError: Error?
    var refreshError: Error?
    var unauthorizedOnce = false
    var unauthorizedAlways = false
    var blockDownload = false
    var blockUpload = false
    var enteredUpload = false
    var foreground = true
    var receivedSnapshot: GenerationSubmissionSnapshot?
    let config = ComfyUIConfiguration(baseURL: URL(string: "https://example.invalid/")!, deviceID: "test-device", usesGateway: true)

    init() { repository = HistoryRepository(directory: root.appendingPathComponent("history")) }
    func cleanup() {
        defaults.removePersistentDomain(forName: suite)
        try? FileManager.default.removeItem(at: root)
    }
    func snapshot(project: UUID? = nil) -> GenerationSubmissionSnapshot {
        .init(projectID: project, prompt: "A", imageData: [Data([1])], durationSeconds: 5,
              aspectRatio: "9:16", megapixels: 0.3, referenceMode: "match", useLightningLoRA: false, seed: 42)
    }
    func coordinator() -> GenerationCoordinator { GenerationCoordinator(repository: repository, journal: journal, runtime: runtime) }
    var runtime: GenerationRuntime {
        .init(upload: { _, _ in
            self.enteredUpload = true
            while self.blockUpload { try await Task.sleep(for: .milliseconds(1)) }
            if let error = self.uploadError { throw error }
            return "image.jpg"
        }, queue: { snapshot, _, _, _ in
            self.queueCalls += 1; self.receivedSnapshot = snapshot
            if let error = self.queueError { throw error }
            return "test-task-123"
        }, output: { _ in
            self.outputCalls += 1
            if self.unauthorizedAlways || (self.unauthorizedOnce && self.outputCalls == 1) {
                throw ComfyUIError.server(status: 401, detail: "expired")
            }
            if let error = self.outputError { throw error }
            return ComfyOutputFile(filename: "result.mp4", subfolder: "", type: "output")
        }, download: { _, _ in
            self.downloads += 1
            while self.blockDownload { try await Task.sleep(for: .milliseconds(1)) }
            try FileManager.default.createDirectory(at: self.root, withIntermediateDirectories: true)
            let url = self.root.appendingPathComponent("fixture.mp4")
            try Data("offline fixture".utf8).write(to: url)
            return url
        }, outputURL: { _, _ in URL(string: "https://example.invalid/result.mp4")! },
              refreshSession: { self.refreshes += 1; if let error = self.refreshError { throw error } },
              isForeground: { self.foreground }, schedule: {}, started: { _ in },
              completed: { _ in self.completions += 1 }, failed: { _ in }, progress: { _, _ in }, automaticPolling: false)
    }
}

@MainActor private func eventually(_ predicate: () -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by: .seconds(5))
    while !predicate() {
        guard ContinuousClock.now < deadline else { throw CocoaError(.userCancelled) }
        try await Task.sleep(for: .milliseconds(1))
    }
}

@Test @MainActor func confirmedQuotaRejectionUnlocksWithoutReplayingPOST() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.queueError = ComfyUIError.server(status: 429, detail: #"{"detail":"今日生成次数已用完"}"#)
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    #expect(!c.isBusy && c.phase == .failed && p.queueCalls == 1)
    #expect(try p.journal.loadReservation() == nil)
}

@Test @MainActor func ambiguousPOSTSurvivesRestartAndBlocksNewGeneration() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.queueError = URLError(.timedOut)
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    #expect(c.hasUncertainSubmission && p.queueCalls == 1)
    let restarted = p.coordinator()
    await restarted.submit(p.snapshot(), configuration: p.config)
    #expect(restarted.hasUncertainSubmission && p.queueCalls == 1)
    try restarted.recoverUnknownSubmission(taskID: "test-task-123")
    #expect(try p.journal.loadPending()?.taskID == "test-task-123")
}

@Test @MainActor func genericUpstream4xxIsNotMistakenForPreDispatchRejection() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.queueError = ComfyUIError.server(status: 422, detail: #"{"detail":"upstream invalid workflow"}"#)
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    #expect(c.hasUncertainSubmission && p.queueCalls == 1)
    #expect(GenerationFailurePolicy.confirmedRejection(
        ComfyUIError.server(status: 429, detail: #"{"detail":"今日生成次数已用完"}"#), usesGateway: false) == nil)
}

@Test @MainActor func canceledUploadNeverQueuesAndLeavesNoReservation() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.blockUpload = true
    let c = p.coordinator()
    let task = Task { await c.submit(p.snapshot(), configuration: p.config) }
    try await eventually { p.enteredUpload }
    task.cancel(); await task.value
    #expect(p.queueCalls == 0 && !c.isBusy)
    #expect(try p.journal.loadReservation() == nil)
}

@Test @MainActor func submitRetainsSnapshotWhileEditorAndProjectChange() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.blockUpload = true
    let a = UUID(), b = UUID()
    var editor = p.snapshot(project: a)
    let original = editor
    let c = p.coordinator()
    let task = Task { await c.submit(original, configuration: p.config) }
    try await eventually { p.enteredUpload }
    editor = p.snapshot(project: b)
    p.blockUpload = false; await task.value
    #expect(editor.projectID == b)
    #expect(c.pending?.projectID == a && p.receivedSnapshot?.projectID == a)
    #expect(!c.beginProjectMutation())
}

@Test @MainActor func transientMonitorFailureRetainsPendingAndDoesNotSubmitAgain() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    p.outputError = URLError(.networkConnectionLost)
    await #expect(throws: URLError.self) { _ = try await c.processPendingGeneration() }
    #expect(c.phase == .retrying && c.canMonitor && c.pending != nil && p.queueCalls == 1)
    p.outputError = nil
    #expect(try await c.processPendingGeneration())
    #expect(p.queueCalls == 1 && p.completions == 1)
}

@Test @MainActor func monitoring401RefreshesOnceAndContinuesOriginalTask() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.unauthorizedOnce = true
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    #expect(try await c.processPendingGeneration())
    #expect(p.refreshes == 1 && p.outputCalls == 2 && p.queueCalls == 1 && c.phase == .completed)
}

@Test @MainActor func repeated401PausesUntilExplicitRetry() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.unauthorizedAlways = true
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    await #expect(throws: GenerationRecoveryError.self) { _ = try await c.processPendingGeneration() }
    #expect(c.phase == .awaitingLogin && c.canRetryMonitoring && !c.canMonitor)
    await #expect(throws: GenerationRecoveryError.self) { _ = try await c.processPendingGeneration() }
    #expect(p.refreshes == 1 && p.outputCalls == 2 && p.queueCalls == 1)
    p.unauthorizedAlways = false
    c.retryPending()
    #expect(try await c.processPendingGeneration())
    #expect(p.queueCalls == 1 && p.completions == 1)
}

@Test @MainActor func storageFailurePausesAndKeepsReceiptForRestart() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    _ = try await p.repository.snapshot()
    let index = p.root.appendingPathComponent("history/generation-history.json")
    try FileManager.default.createDirectory(at: index, withIntermediateDirectories: true)
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    await #expect(throws: GenerationRecoveryError.self) { _ = try await c.processPendingGeneration() }
    #expect(c.phase == .storageBlocked && c.canRetryMonitoring && !c.canMonitor)
    #expect(try p.journal.loadPending()?.taskID == "test-task-123")
    #expect(p.completions == 0 && p.queueCalls == 1)
    try FileManager.default.removeItem(at: index)
    c.retryPending()
    #expect(try await c.processPendingGeneration())
    #expect(p.completions == 1 && p.queueCalls == 1)
}

@Test @MainActor func simultaneousForegroundAndBackgroundCompleteOnlyOnce() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    p.blockDownload = true
    let first = Task { try await c.processPendingGeneration() }
    try await eventually { p.downloads == 1 }
    let second = Task { try await c.processPendingGeneration() }
    await Task.yield()
    p.blockDownload = false
    #expect(try await first.value)
    #expect(try await second.value)
    #expect(p.downloads == 1 && p.completions == 1)
    #expect(try await p.repository.snapshot().records.count == 1)
}

@Test @MainActor func backgroundCancellationKeepsTaskRecoverable() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    p.blockDownload = true; p.foreground = false
    let task = Task { try await c.processPendingGeneration() }
    try await eventually { p.downloads == 1 }
    c.cancelBackgroundWork()
    await #expect(throws: CancellationError.self) { _ = try await task.value }
    #expect(c.pending != nil && p.completions == 0 && p.queueCalls == 1)
    p.blockDownload = false
    let restarted = p.coordinator()
    #expect(try await restarted.processPendingGeneration())
    #expect(p.queueCalls == 1 && p.completions == 1)
}

@Test @MainActor func failedSessionRefreshStopsPollingWithoutLosingTask() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.unauthorizedAlways = true; p.refreshError = URLError(.userAuthenticationRequired)
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    await #expect(throws: GenerationRecoveryError.self) { _ = try await c.processPendingGeneration() }
    #expect(c.phase == .awaitingLogin && !c.canMonitor && c.pending != nil)
    #expect(p.refreshes == 1 && p.outputCalls == 1 && p.queueCalls == 1)
}

@Test @MainActor func confirmedExecutionFailureClearsPendingReceipt() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    p.outputError = ComfyUIError.executionFailed("fixture failure")
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    #expect(try await c.processPendingGeneration())
    #expect(c.phase == .failed && !c.isBusy && p.completions == 0)
    #expect(try p.journal.loadPending() == nil)
}

@Test @MainActor func restartAfterIndexCommitSkipsNetworkAndOnlyAcknowledges() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    let pending = try #require(c.pending)
    try FileManager.default.createDirectory(at: p.root, withIntermediateDirectories: true)
    let source = p.root.appendingPathComponent("already-saved.mp4")
    try Data("fixture".utf8).write(to: source)
    let record = GenerationHistoryRecord(id: UUID(), createdAt: pending.createdAt, prompt: pending.prompt,
        durationSeconds: 5, aspectRatio: "9:16", megapixels: 0.3, referenceMode: "match", useLightningLoRA: false,
        taskID: pending.taskID, projectID: pending.projectID, remoteVideoURL: URL(string: "https://example.invalid/result.mp4")!)
    _ = try await p.repository.upsert(record, downloadedVideoURL: source)
    p.outputError = URLError(.notConnectedToInternet)
    let restarted = p.coordinator()
    #expect(try await restarted.processPendingGeneration())
    #expect(p.outputCalls == 0 && p.downloads == 0 && p.completions == 1 && p.queueCalls == 1)
}

@Test @MainActor func corruptTaskJournalFailsClosed() async throws {
    let p = GenerationProbe(); defer { p.cleanup() }
    let bad = Data("broken".utf8)
    p.defaults.set(bad, forKey: "com.flyingrtx.framemark.pendingGeneration")
    let c = p.coordinator()
    await c.submit(p.snapshot(), configuration: p.config)
    #expect(c.phase == .storageBlocked && c.isBusy && p.queueCalls == 0)
    #expect(p.defaults.data(forKey: "com.flyingrtx.framemark.pendingGeneration") == bad)
}
