import Combine
import Foundation

@MainActor
final class GenerationCoordinator: ObservableObject {
    enum Phase: Equatable {
        case idle, uploading, queued, downloading, retrying, awaitingConfirmation
        case awaitingLogin, storageBlocked, monitoringPaused, completed, failed
    }
    @Published private(set) var phase: Phase = .idle
    @Published private(set) var pending: PendingGeneration?
    @Published private(set) var stateMessage: String?
    @Published private(set) var progress: Double?
    @Published private(set) var errorMessage: String?
    @Published private(set) var projectMutationInProgress = false
    @Published private var reservation: SubmissionReservation?
    @Published private var submitting = false
    @Published private var completing = false
    private var monitoringPaused = false
    private var corruptJournal = false
    private var refreshedAuthentication = false
    private var pollTask: Task<Void, Never>?
    private var completionTask: Task<Bool, Error>?
    private var completionTaskID: String?
    private let repository: HistoryRepository
    private let journal: GenerationJournal
    private let runtime: GenerationRuntime

    var isBusy: Bool { submitting || completing || pending != nil || reservation != nil || projectMutationInProgress || corruptJournal }
    var hasUncertainSubmission: Bool { reservation != nil && pending == nil && !submitting && !corruptJournal }
    var activeProjectID: UUID? { pending?.projectID ?? reservation?.metadata.projectID }
    var canMonitor: Bool { pending != nil && !monitoringPaused && !corruptJournal }
    var canRetryMonitoring: Bool { pending != nil && monitoringPaused && !completing && !corruptJournal }

    init(repository: HistoryRepository = .shared, journal: GenerationJournal, runtime: GenerationRuntime) {
        self.repository = repository
        self.journal = journal
        self.runtime = runtime
        do {
            pending = try journal.loadPending()
            reservation = try journal.loadReservation()
            if pending != nil {
                journal.clearReservation(); reservation = nil; phase = .queued
            } else if let reservation, !reservation.sentToServer {
                journal.clearReservation(); self.reservation = nil
            } else if reservation != nil {
                phase = .awaitingConfirmation
                stateMessage = "提交结果待确认"
                errorMessage = "提交响应丢失，服务可能已接收任务。请先确认，避免重复生成。"
            }
        } catch {
            corruptJournal = true
            phase = .storageBlocked
            errorMessage = "本地任务记录无法读取，已阻止覆盖：\(error.localizedDescription)"
        }
    }

    func submit(_ snapshot: GenerationSubmissionSnapshot, configuration: ComfyUIConfiguration) async {
        guard !isBusy, !snapshot.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        submitting = true; errorMessage = nil; progress = nil; phase = .uploading
        let metadata = PendingGeneration(taskID: UUID().uuidString, prompt: snapshot.prompt,
            durationSeconds: snapshot.durationSeconds, aspectRatio: snapshot.aspectRatio, megapixels: snapshot.megapixels,
            referenceMode: snapshot.referenceMode, useLightningLoRA: snapshot.useLightningLoRA,
            projectID: snapshot.projectID, createdAt: .now, baseURL: configuration.baseURL,
            deviceID: configuration.deviceID, usesGateway: configuration.usesGateway)
        reservation = SubmissionReservation(metadata: metadata, sentToServer: false)
        var dispatched = false
        defer { submitting = false }
        do {
            try journal.saveReservation(reservation!)
            var references: [String] = []
            for (index, data) in snapshot.imageData.enumerated() {
                try Task.checkCancellation()
                stateMessage = "正在上传参考图 \(index + 1) / \(snapshot.imageData.count)"
                references.append(try await runtime.upload(data, configuration))
            }
            try Task.checkCancellation()
            reservation!.sentToServer = true
            try journal.saveReservation(reservation!)
            stateMessage = "正在提交任务"
            dispatched = true
            let id = try await runtime.queue(snapshot, references, metadata.taskID, configuration)
            let accepted = metadata.replacingTaskID(id)
            // Keep an in-memory receipt even when persistence fails; never retry the POST.
            pending = accepted
            do { try journal.savePending(accepted) }
            catch { throw GenerationRecoveryError.storage(error.localizedDescription) }
            journal.clearReservation(); reservation = nil
            monitoringPaused = false; refreshedAuthentication = false
            phase = .queued; progress = 0.02; stateMessage = "任务已进入生成队列"
            runtime.schedule()
            resume() // Notification permission must not hold up result monitoring.
            await runtime.started(accepted)
        } catch {
            if pending != nil {
                pauseFor(error)
            } else if dispatched {
                if let reason = GenerationFailurePolicy.confirmedRejection(error, usesGateway: configuration.usesGateway) {
                    journal.clearReservation(); reservation = nil
                    phase = .failed; stateMessage = "请求被明确拒绝，未创建任务"; errorMessage = reason
                } else {
                    phase = .awaitingConfirmation; stateMessage = "提交结果待确认"
                    errorMessage = "未收到可靠的提交确认。请核对服务端任务；不会自动重发生成请求。"
                }
            } else {
                journal.clearReservation(); reservation = nil
                phase = .failed; stateMessage = "尚未提交生成任务"
                errorMessage = "准备或上传未完成：\(error.localizedDescription)"
            }
        }
    }

    func acknowledgeUnknownSubmission() {
        guard hasUncertainSubmission else { return }
        journal.clearReservation(); reservation = nil; phase = .idle; errorMessage = nil; stateMessage = nil
    }

    func recoverUnknownSubmission(taskID: String) throws {
        let id = taskID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard hasUncertainSubmission, let metadata = reservation?.metadata,
              id.range(of: "^[A-Za-z0-9_-]{8,128}$", options: .regularExpression) != nil else {
            throw ComfyUIError.invalidResponse("请输入服务端返回的有效任务 ID")
        }
        let recovered = metadata.replacingTaskID(id)
        try journal.savePending(recovered)
        pending = recovered; reservation = nil; journal.clearReservation()
        monitoringPaused = false; refreshedAuthentication = false; errorMessage = nil; phase = .queued
        runtime.schedule(); resume()
    }

    func retryPending() {
        guard canRetryMonitoring else { return }
        // For a known receipt whose initial journal save failed, try persistence again first.
        do {
            if let pending { try journal.savePending(pending) }
            journal.clearReservation(); reservation = nil
        } catch { pauseFor(GenerationRecoveryError.storage(error.localizedDescription)); return }
        monitoringPaused = false; refreshedAuthentication = false
        errorMessage = nil; phase = .queued; runtime.schedule(); resume()
    }

    func resume() {
        guard runtime.automaticPolling, runtime.isForeground(), pollTask == nil, canMonitor, let current = pending else { return }
        pollTask = Task { [weak self] in
            guard let self else { return }
            var failures = 0
            while !Task.isCancelled, canMonitor, pending?.taskID == current.taskID {
                do {
                    if try await processPendingGeneration() { break }
                    failures = 0
                    updateEstimate(current)
                } catch is CancellationError { break }
                catch {
                    if !canMonitor { break }
                    failures += 1
                }
                let seconds = failures == 0 ? 5.0 : min(60, pow(2, Double(min(failures, 5))) * 3)
                do { try await Task.sleep(for: .seconds(seconds)) } catch { break }
            }
            pollTask = nil
            if canMonitor, runtime.isForeground() { resume() }
        }
    }

    func pauseForegroundPolling() { pollTask?.cancel(); if canMonitor { runtime.schedule() } }
    func cancelBackgroundWork() { if !runtime.isForeground() { completionTask?.cancel() } }

    func processPendingGeneration() async throws -> Bool {
        guard let current = pending else { return true }
        guard canMonitor else { throw GenerationRecoveryError.paused(errorMessage ?? "任务监控已暂停") }
        if completionTaskID == current.taskID, let completionTask { return try await completionTask.value }
        let task = Task { try await self.completeIfReady(current) }
        completing = true; completionTask = task; completionTaskID = current.taskID
        defer {
            if completionTaskID == current.taskID { completionTask = nil; completionTaskID = nil; completing = false }
        }
        return try await task.value
    }

    private func completeIfReady(_ current: PendingGeneration) async throws -> Bool {
        do {
            let existing: GenerationHistoryRecord?
            do { existing = try await repository.cachedRecord(taskID: current.taskID) }
            catch HistoryRepositoryError.deletedGeneration { throw HistoryRepositoryError.deletedGeneration }
            catch { throw GenerationRecoveryError.storage(error.localizedDescription) }
            if existing != nil { try await finish(current); return true }
            guard let file = try await readWithSessionRecovery({ try await self.runtime.output(current) }) else {
                refreshedAuthentication = false
                return false
            }
            try Task.checkCancellation()
            phase = .downloading; progress = 0.96; stateMessage = "视频已生成，正在下载并保存"
            let url = try await readWithSessionRecovery { try await self.runtime.download(file, current) }
            let record = GenerationHistoryRecord(id: UUID(), createdAt: current.createdAt, prompt: current.prompt,
                durationSeconds: current.durationSeconds, aspectRatio: current.aspectRatio, megapixels: current.megapixels,
                referenceMode: current.referenceMode, useLightningLoRA: current.useLightningLoRA,
                taskID: current.taskID, projectID: current.projectID, remoteVideoURL: runtime.outputURL(file, current))
            do { _ = try await repository.upsert(record, downloadedVideoURL: url) }
            catch HistoryRepositoryError.deletedGeneration { throw HistoryRepositoryError.deletedGeneration }
            catch { throw GenerationRecoveryError.storage(error.localizedDescription) }
            try await finish(current)
            return true
        } catch HistoryRepositoryError.deletedGeneration {
            try journal.clearPending(taskID: current.taskID)
            pending = nil; phase = .idle
            return true
        } catch is CancellationError { throw CancellationError() }
        catch {
            if case ComfyUIError.executionFailed = error {
                try journal.clearPending(taskID: current.taskID)
                pending = nil; phase = .failed; progress = nil
                stateMessage = "服务器确认生成失败"; errorMessage = error.localizedDescription
                await runtime.failed(current)
                return true
            }
            if GenerationFailurePolicy.shouldPauseMonitoring(error) || error is CocoaError {
                pauseFor(error is CocoaError ? GenerationRecoveryError.storage(error.localizedDescription) : error)
            } else {
                phase = .retrying; stateMessage = "连接暂时中断，保留任务并重试"
                errorMessage = "尚未确认任务失败，不会重新提交。\(error.localizedDescription)"
            }
            throw error
        }
    }

    /// GET/download retry only. Never used for queue submission.
    private func readWithSessionRecovery<T: Sendable>(_ operation: () async throws -> T) async throws -> T {
        do { return try await operation() }
        catch {
            guard GenerationFailurePolicy.needsAuthentication(error) else { throw error }
            guard !refreshedAuthentication else { throw GenerationRecoveryError.loginRequired }
            refreshedAuthentication = true
            do { try await runtime.refreshSession() }
            catch { throw GenerationRecoveryError.loginRequired }
            do { return try await operation() }
            catch {
                if GenerationFailurePolicy.needsAuthentication(error) { throw GenerationRecoveryError.loginRequired }
                throw error
            }
        }
    }

    private func pauseFor(_ error: Error) {
        monitoringPaused = true; progress = nil
        switch error {
        case GenerationRecoveryError.loginRequired: phase = .awaitingLogin; stateMessage = "等待重新登录"
        case GenerationRecoveryError.storage: phase = .storageBlocked; stateMessage = "本地保存受阻，原任务已保留"
        default: phase = .monitoringPaused; stateMessage = "任务监控已暂停，请处理错误后继续"
        }
        errorMessage = error.localizedDescription
    }

    private func finish(_ current: PendingGeneration) async throws {
        guard pending?.taskID == current.taskID else { return }
        do { try journal.markCompleted(current) }
        catch { throw GenerationRecoveryError.storage(error.localizedDescription) }
        pending = nil; phase = .completed; progress = 1
        stateMessage = "生成完成，已保存到本机"; errorMessage = nil
        await runtime.completed(current)
    }

    private func updateEstimate(_ current: PendingGeneration) {
        let elapsed = max(0, Date().timeIntervalSince(current.createdAt))
        let estimate = max(current.useLightningLoRA ? 90.0 : 180.0,
            Double(current.durationSeconds) * (current.useLightningLoRA ? 14 : 35) * (current.megapixels > 0.3 ? 1.7 : 1))
        let value = min(0.95, max(0.03, elapsed / estimate * 0.9))
        phase = .queued; progress = value; errorMessage = nil
        stateMessage = "已耗时 \(Int(elapsed)) 秒 · 预计进度 \(Int(value * 100))%"
        Task { await runtime.progress(current, value) }
    }

    func beginProjectMutation() -> Bool {
        guard !isBusy else { return false }
        projectMutationInProgress = true
        return true
    }
    func endProjectMutation() { projectMutationInProgress = false }
}
