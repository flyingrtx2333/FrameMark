import Foundation

struct ComfyUIConfiguration: Sendable, Equatable {
    let baseURL: URL
    let deviceID: String
    let usesGateway: Bool
}

struct PendingGeneration: Codable, Sendable {
    let taskID: String
    let prompt: String
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let projectID: UUID?
    let createdAt: Date
    let baseURL: URL
    let deviceID: String
    let usesGateway: Bool
    var configuration: ComfyUIConfiguration { .init(baseURL: baseURL, deviceID: deviceID, usesGateway: usesGateway) }
    func replacingTaskID(_ id: String) -> Self {
        Self(taskID: id, prompt: prompt, durationSeconds: durationSeconds, aspectRatio: aspectRatio,
             megapixels: megapixels, referenceMode: referenceMode, useLightningLoRA: useLightningLoRA,
             projectID: projectID, createdAt: createdAt, baseURL: baseURL, deviceID: deviceID, usesGateway: usesGateway)
    }
}

struct SubmissionReservation: Codable, Sendable {
    let metadata: PendingGeneration
    var sentToServer: Bool
}

/// Same on-device keys as the previous stores. Tests use a disposable UserDefaults suite.
@MainActor
final class GenerationJournal {
    private let defaults: UserDefaults
    init(defaults: UserDefaults = .standard) { self.defaults = defaults }
    private let pendingKey = "com.flyingrtx.framemark.pendingGeneration"
    private let reservationKey = "com.flyingrtx.framemark.submissionReservation"
    private let completedKey = "com.flyingrtx.framemark.completedGeneration"

    func loadPending() throws -> PendingGeneration? { try load(PendingGeneration.self, key: pendingKey) }
    func loadReservation() throws -> SubmissionReservation? { try load(SubmissionReservation.self, key: reservationKey) }
    func savePending(_ value: PendingGeneration) throws {
        if let existing = try loadPending(), existing.taskID != value.taskID { throw ComfyUIError.invalidResponse("已有未解决任务") }
        defaults.set(try JSONEncoder().encode(value), forKey: pendingKey)
    }
    func saveReservation(_ value: SubmissionReservation) throws { defaults.set(try JSONEncoder().encode(value), forKey: reservationKey) }
    func clearReservation() { defaults.removeObject(forKey: reservationKey) }
    func clearPending(taskID: String) throws {
        guard try loadPending()?.taskID == taskID else { return }
        defaults.removeObject(forKey: pendingKey)
    }
    func markCompleted(_ pending: PendingGeneration) throws {
        struct Receipt: Codable { let taskID: String; let projectID: UUID? }
        defaults.set(try JSONEncoder().encode(Receipt(taskID: pending.taskID, projectID: pending.projectID)), forKey: completedKey)
        try clearPending(taskID: pending.taskID)
    }
    private func load<T: Decodable>(_ type: T.Type, key: String) throws -> T? {
        guard let object = defaults.object(forKey: key) else { return nil }
        guard let data = object as? Data else { throw ComfyUIError.invalidResponse("本地任务记录格式损坏，已阻止覆盖") }
        return try JSONDecoder().decode(type, from: data)
    }
}

/// Only adapters know UIKit, HTTP, Keychain and LiveActivity. Offline tests run the real coordinator.
@MainActor
struct GenerationRuntime {
    let upload: (Data, ComfyUIConfiguration) async throws -> String
    let queue: (GenerationSubmissionSnapshot, [String], String, ComfyUIConfiguration) async throws -> String
    let output: (PendingGeneration) async throws -> ComfyOutputFile?
    let download: (ComfyOutputFile, PendingGeneration) async throws -> URL
    let outputURL: (ComfyOutputFile, PendingGeneration) -> URL
    let refreshSession: () async throws -> Void
    let isForeground: () -> Bool
    let schedule: () -> Void
    let started: (PendingGeneration) async -> Void
    let completed: (PendingGeneration) async -> Void
    let failed: (PendingGeneration) async -> Void
    let progress: (PendingGeneration, Double) async -> Void
    var automaticPolling = true
}

enum GenerationRecoveryError: LocalizedError {
    case loginRequired, storage(String), paused(String)
    var errorDescription: String? {
        switch self {
        case .loginRequired: "登录状态无法恢复，请重新登录后继续原任务。"
        case let .storage(message): "本地保存未完成：\(message)。原任务保留，不会重新生成。"
        case let .paused(message): message
        }
    }
}

enum GenerationFailurePolicy {
    static func needsAuthentication(_ error: Error) -> Bool {
        if case let ComfyUIError.server(status, _) = error { return status == 401 }
        return false
    }

    /// Verified against FlyingrtxFast's pre-dispatch quota checks. Arbitrary upstream 4xx/5xx are NOT proof of rejection.
    static func confirmedRejection(_ error: Error, usesGateway: Bool) -> String? {
        guard usesGateway, case let ComfyUIError.server(status, detail) = error,
              let object = try? JSONSerialization.jsonObject(with: Data(detail.utf8)) as? [String: Any],
              let message = object["detail"] as? String else { return nil }
        let quotaMessages = ["今日生成次数已用完", "今日免费生成次数已用完", "免费生成次数已用完，登录后每天可免费生成一次"]
        if status == 429 && quotaMessages.contains(message) { return message }
        if status == 403 && message == "帧章账号已停用" { return message }
        if status == 422 && message == "缺少有效的帧章设备标识" { return message }
        return nil
    }

    static func shouldPauseMonitoring(_ error: Error) -> Bool {
        if error is GenerationRecoveryError { return true }
        if case let ComfyUIError.server(status, _) = error {
            return (400..<500).contains(status) && ![408, 429].contains(status)
        }
        if error is DecodingError { return true }
        return false
    }
}
