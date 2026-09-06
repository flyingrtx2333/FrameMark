import Combine
import Foundation
import UIKit

/// App-scoped task ownership. Views and BGProcessingTask share the same completion flight.
@MainActor
final class GenerationCoordinator: ObservableObject {
    static let shared = GenerationCoordinator()

    enum Phase: Equatable { case idle, uploading, queued, downloading, retrying, awaitingConfirmation, completed, failed }
    @Published private(set) var phase: Phase = .idle
    @Published private(set) var pending: PendingGeneration?
    @Published private(set) var stateMessage: String?
    @Published private(set) var progress: Double?
    @Published private(set) var errorMessage: String?
    @Published private(set) var projectMutationInProgress = false
    @Published private var reservation: SubmissionReservation?
    @Published private var submitting = false
    private var pollTask: Task<Void, Never>?
    private var completionTask: Task<Bool, Error>?
    private var completionTaskID: String?
    private let repository: HistoryRepository

    var isBusy: Bool { submitting || pending != nil || reservation != nil || projectMutationInProgress }
    var hasUncertainSubmission: Bool { reservation != nil && pending == nil && !submitting }
    var activeProjectID: UUID? { pending?.projectID ?? reservation?.metadata.projectID }

    init(repository: HistoryRepository = .shared) {
        self.repository = repository
        pending = PendingGenerationStore.load()
        reservation = SubmissionReservationStore.load()
        if pending != nil {
            SubmissionReservationStore.clear()
            reservation = nil
            phase = .queued
        } else if let reservation, !reservation.sentToServer {
            // Uploads are not billable generation submissions. An interrupted upload can be retried.
            SubmissionReservationStore.clear()
            self.reservation = nil
        } else if reservation != nil {
            phase = .awaitingConfirmation
            stateMessage = "提交结果待确认"
            errorMessage = "提交响应丢失，服务可能已接收任务。请先到服务端确认，避免重复生成。"
        }
    }

    func submit(_ snapshot: GenerationSubmissionSnapshot, configuration: ComfyUIConfiguration) async {
        guard !isBusy else { return }
        submitting = true
        errorMessage = nil
        progress = nil
        phase = .uploading
        let metadata = PendingGeneration(
            taskID: UUID().uuidString, prompt: snapshot.prompt, durationSeconds: snapshot.durationSeconds,
            aspectRatio: snapshot.aspectRatio, megapixels: snapshot.megapixels,
            referenceMode: snapshot.referenceMode, useLightningLoRA: snapshot.useLightningLoRA,
            projectID: snapshot.projectID, createdAt: .now, baseURL: configuration.baseURL,
            deviceID: configuration.deviceID, usesGateway: configuration.usesGateway
        )
        reservation = SubmissionReservation(metadata: metadata, sentToServer: false)
        defer { submitting = false }
        do {
            try SubmissionReservationStore.save(reservation!)
            let client = ComfyUIClient(configuration: configuration)
            var references: [String] = []
            for (index, data) in snapshot.imageData.enumerated() {
                try Task.checkCancellation()
                stateMessage = "正在上传参考图 \(index + 1) / \(snapshot.imageData.count)"
                references.append(try await client.uploadReference(
                    data: data, fileName: "framemark-image-\(UUID().uuidString).jpg", contentType: "image/jpeg"
                ))
            }
            try Task.checkCancellation()
            let request = ComfyH3Request(
                prompt: snapshot.prompt, durationSeconds: snapshot.durationSeconds, aspectRatio: snapshot.aspectRatio,
                megapixels: snapshot.megapixels, referenceMode: snapshot.referenceMode,
                useLightningLoRA: snapshot.useLightningLoRA, seed: snapshot.seed
            )
            reservation!.sentToServer = true
            try SubmissionReservationStore.save(reservation!)
            stateMessage = "正在提交任务"
            let id = try await client.queueH3Video(
                request, imageReferences: references, audioReferences: [], submissionID: metadata.taskID
            )
            let accepted = metadata.replacingTaskID(id)
            // Persist the receipt BEFORE quota refresh, notifications or any further await.
            try PendingGenerationStore.save(accepted)
            pending = accepted
            SubmissionReservationStore.clear()
            reservation = nil
            phase = .queued
            progress = 0.02
            stateMessage = "任务已进入生成队列"
            GenerationBackgroundMonitor.schedule()
            await GenerationLiveActivityManager.start(for: accepted)
            await GenerationNotifications.requestAuthorization()
            resume()
        } catch {
            if reservation?.sentToServer == true {
                phase = .awaitingConfirmation
                stateMessage = "提交结果待确认"
                errorMessage = "未收到明确的提交结果。任务可能仍在服务器运行，请先确认，勿重复提交。"
            } else {
                reservation = nil
                SubmissionReservationStore.clear()
                phase = .failed
                errorMessage = "参考图上传未完成：\(error.localizedDescription)"
            }
        }
    }

    /// Explicit user acknowledgement only; never automatically replay an ambiguous POST.
    func acknowledgeUnknownSubmission() {
        guard hasUncertainSubmission else { return }
        SubmissionReservationStore.clear()
        reservation = nil
        phase = .idle
        errorMessage = nil
        stateMessage = nil
    }

    func recoverUnknownSubmission(taskID: String) throws {
        guard hasUncertainSubmission, let metadata = reservation?.metadata,
              UUID(uuidString: taskID.trimmingCharacters(in: .whitespacesAndNewlines)) != nil else {
            throw ComfyUIError.invalidResponse("请输入服务端返回的有效任务 UUID")
        }
        let recovered = metadata.replacingTaskID(taskID.trimmingCharacters(in: .whitespacesAndNewlines))
        try PendingGenerationStore.save(recovered)
        pending = recovered
        reservation = nil
        SubmissionReservationStore.clear()
        errorMessage = nil
        phase = .queued
        resume()
    }

    func resume() {
        guard pollTask == nil, let current = pending, UIApplication.shared.applicationState != .background else { return }
        pollTask = Task { [weak self] in
            guard let self else { return }
            var failures = 0
            while !Task.isCancelled, pending?.taskID == current.taskID {
                do {
                    if try await processPendingGeneration() { break }
                    failures = 0
                    updateEstimate(current)
                } catch is CancellationError { break }
                catch {
                    if handleTerminal(error, pending: current) { break }
                    failures += 1
                    phase = .retrying
                    stateMessage = "连接暂时中断，保留任务并重试"
                    errorMessage = "尚未确认任务失败，不会重新提交。\(error.localizedDescription)"
                }
                let delay = failures == 0 ? 5.0 : min(60.0, pow(2.0, Double(min(failures, 5))) * 3)
                do { try await Task.sleep(for: .seconds(delay)) }
                catch { break }
            }
            pollTask = nil
            if pending != nil, UIApplication.shared.applicationState == .active {
                resume()
            }
        }
    }

    func pauseForegroundPolling() {
        pollTask?.cancel()
        // Keep the reference until the loop exits; rapid foreground transitions cannot start two loops.
        if pending != nil { GenerationBackgroundMonitor.schedule() }
    }

    func cancelBackgroundWork() {
        guard UIApplication.shared.applicationState == .background else { return }
        completionTask?.cancel()
    }

    /// Also used by the background scheduler. The flight covers download, commit and acknowledgement.
    func processPendingGeneration() async throws -> Bool {
        guard let current = pending else { return true }
        if completionTaskID == current.taskID, let completionTask { return try await completionTask.value }
        let task = Task { try await self.completeIfReady(current) }
        completionTask = task
        completionTaskID = current.taskID
        defer {
            if completionTaskID == current.taskID { completionTask = nil; completionTaskID = nil }
        }
        return try await task.value
    }

    private func completeIfReady(_ current: PendingGeneration) async throws -> Bool {
        do {
            if let existing = try await repository.record(taskID: current.taskID), existing.hasCachedVideo {
                await finish(current)
                return true
            }
            let client = ComfyUIClient(configuration: current.configuration)
            guard let file = try await client.outputFile(for: current.taskID) else { return false }
            try Task.checkCancellation()
            phase = .downloading
            progress = 0.96
            stateMessage = "视频已生成，正在下载并保存"
            let url = try await client.downloadOutput(for: file)
            let record = GenerationHistoryRecord(
                id: UUID(), createdAt: current.createdAt, prompt: current.prompt,
                durationSeconds: current.durationSeconds, aspectRatio: current.aspectRatio,
                megapixels: current.megapixels, referenceMode: current.referenceMode,
                useLightningLoRA: current.useLightningLoRA, taskID: current.taskID,
                projectID: current.projectID, remoteVideoURL: client.outputURL(for: file)
            )
            // Repository owns the staging file now and cleans it on success, deduplication or failure.
            _ = try await repository.upsert(record, downloadedVideoURL: url)
            await finish(current)
            return true
        } catch HistoryRepositoryError.deletedGeneration {
            PendingGenerationStore.clear(taskID: current.taskID)
            pending = nil
            phase = .idle
            return true
        } catch {
            if handleTerminal(error, pending: current) { return true }
            throw error
        }
    }

    private func finish(_ current: PendingGeneration) async {
        guard pending?.taskID == current.taskID else { return }
        CompletedGenerationStore.save(taskID: current.taskID, projectID: current.projectID)
        PendingGenerationStore.clear(taskID: current.taskID)
        pending = nil
        phase = .completed
        progress = 1
        stateMessage = "生成完成，已保存到本机"
        errorMessage = nil
        let notify = UIApplication.shared.applicationState != .active
        await GenerationLiveActivityManager.complete(taskID: current.taskID)
        if notify { await GenerationNotifications.notifyCompleted(taskID: current.taskID) }
    }

    private func handleTerminal(_ error: Error, pending current: PendingGeneration) -> Bool {
        guard case ComfyUIError.executionFailed = error else { return false }
        PendingGenerationStore.clear(taskID: current.taskID)
        if pending?.taskID == current.taskID { pending = nil }
        phase = .failed
        progress = nil
        errorMessage = error.localizedDescription
        stateMessage = "服务器确认生成失败"
        Task { await GenerationLiveActivityManager.fail(taskID: current.taskID, message: "服务器确认生成失败") }
        return true
    }

    private func updateEstimate(_ current: PendingGeneration) {
        let elapsed = Date().timeIntervalSince(current.createdAt)
        let perSecond = current.useLightningLoRA ? 14.0 : 35.0
        let estimated = max(current.useLightningLoRA ? 90.0 : 180.0,
                            Double(current.durationSeconds) * perSecond * (current.megapixels > 0.3 ? 1.7 : 1))
        progress = min(0.95, max(0.03, elapsed / estimated * 0.9))
        phase = .queued
        errorMessage = nil
        stateMessage = "已耗时 \(Int(elapsed)) 秒 · 预计进度 \(Int((progress ?? 0) * 100))%"
        let value = progress
        Task { await GenerationLiveActivityManager.update(taskID: current.taskID, progress: value, status: "正在生成视频") }
    }

    /// Shared guard used during project deletion so a suspended migration cannot race a new submission.
    func beginProjectMutation() -> Bool {
        guard !isBusy else { return false }
        projectMutationInProgress = true
        return true
    }
    func endProjectMutation() { projectMutationInProgress = false }
}
