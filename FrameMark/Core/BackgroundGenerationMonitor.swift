import BackgroundTasks
import Foundation
import UIKit
import UserNotifications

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

    var configuration: ComfyUIConfiguration {
        ComfyUIConfiguration(baseURL: baseURL, deviceID: deviceID, usesGateway: usesGateway)
    }
}

enum PendingGenerationStore {
    private static let key = "com.flyingrtx.framemark.pendingGeneration"

    static func load() -> PendingGeneration? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(PendingGeneration.self, from: data)
    }

    static func save(_ generation: PendingGeneration) {
        guard let data = try? JSONEncoder().encode(generation) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    static func clear(taskID: String) {
        guard load()?.taskID == taskID else { return }
        UserDefaults.standard.removeObject(forKey: key)
    }
}

private struct CompletedGenerationReceipt: Codable {
    let taskID: String
    let projectID: UUID?
}

enum CompletedGenerationStore {
    private static let key = "com.flyingrtx.framemark.completedGeneration"

    static func save(taskID: String, projectID: UUID?) {
        let receipt = CompletedGenerationReceipt(taskID: taskID, projectID: projectID)
        guard let data = try? JSONEncoder().encode(receipt) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    static func load() -> (taskID: String, projectID: UUID?)? {
        guard let data = UserDefaults.standard.data(forKey: key),
              let receipt = try? JSONDecoder().decode(CompletedGenerationReceipt.self, from: data)
        else { return nil }
        return (receipt.taskID, receipt.projectID)
    }

    static func clear(taskID: String) {
        guard load()?.taskID == taskID else { return }
        UserDefaults.standard.removeObject(forKey: key)
    }
}

enum GenerationNotifications {
    static func requestAuthorization() async {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
    }

    static func notifyCompleted() async {
        let content = UNMutableNotificationContent()
        content.title = "视频生成完成"
        content.body = "视频已保存到帧章生成历史。"
        content.sound = .default
        let request = UNNotificationRequest(
            identifier: "framemark-generation-completed-\(UUID().uuidString)",
            content: content,
            trigger: nil
        )
        try? await UNUserNotificationCenter.current().add(request)
    }
}

enum GenerationBackgroundMonitor {
    static let taskIdentifier = "com.flyingrtx.framemark.generation-monitor"

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: nil) { task in
            guard let processingTask = task as? BGProcessingTask else {
                task.setTaskCompleted(success: false)
                return
            }
            handle(processingTask)
        }
    }

    static func schedule() {
        let request = BGProcessingTaskRequest(identifier: taskIdentifier)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        try? BGTaskScheduler.shared.submit(request)
    }

    static func handle(_ backgroundTask: BGProcessingTask) {
        let taskBox = BackgroundTaskBox(backgroundTask)
        let worker = Task {
            var completed = false
            while !Task.isCancelled, PendingGenerationStore.load() != nil {
                if await processPendingGeneration() {
                    completed = true
                    break
                }
                try? await Task.sleep(for: .seconds(15))
            }
            if !completed, PendingGenerationStore.load() != nil {
                schedule()
            }
            taskBox.task.setTaskCompleted(success: true)
        }
        backgroundTask.expirationHandler = {
            worker.cancel()
            schedule()
        }
    }

    @discardableResult
    static func processPendingGeneration() async -> Bool {
        guard let pending = PendingGenerationStore.load() else { return true }
        let client = ComfyUIClient(configuration: pending.configuration)
        do {
            guard let file = try await client.outputFile(for: pending.taskID) else { return false }
            let remoteURL = client.outputURL(for: file)
            let downloadedURL = try await client.downloadOutput(for: file)
            let history = await MainActor.run { GenerationHistoryStore() }
            _ = try await history.addGeneration(
                prompt: pending.prompt,
                durationSeconds: pending.durationSeconds,
                aspectRatio: pending.aspectRatio,
                megapixels: pending.megapixels,
                referenceMode: pending.referenceMode,
                useLightningLoRA: pending.useLightningLoRA,
                taskID: pending.taskID,
                projectID: pending.projectID,
                remoteVideoURL: remoteURL,
                downloadedVideoURL: downloadedURL
            )
            CompletedGenerationStore.save(taskID: pending.taskID, projectID: pending.projectID)
            PendingGenerationStore.clear(taskID: pending.taskID)
            await GenerationLiveActivityManager.complete(taskID: pending.taskID)
            await GenerationNotifications.notifyCompleted()
            return true
        } catch {
            await GenerationLiveActivityManager.update(
                taskID: pending.taskID,
                progress: nil,
                status: "等待生成服务响应"
            )
            return false
        }
    }
}

private final class BackgroundTaskBox: @unchecked Sendable {
    let task: BGProcessingTask

    init(_ task: BGProcessingTask) {
        self.task = task
    }
}

final class FrameMarkAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        GenerationBackgroundMonitor.register()
        return true
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        if PendingGenerationStore.load() != nil {
            GenerationBackgroundMonitor.schedule()
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound, .badge])
    }
}
