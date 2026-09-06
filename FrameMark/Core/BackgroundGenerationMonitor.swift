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

    func replacingTaskID(_ id: String) -> Self {
        Self(taskID: id, prompt: prompt, durationSeconds: durationSeconds, aspectRatio: aspectRatio,
             megapixels: megapixels, referenceMode: referenceMode, useLightningLoRA: useLightningLoRA,
             projectID: projectID, createdAt: createdAt, baseURL: baseURL, deviceID: deviceID, usesGateway: usesGateway)
    }
}

@MainActor
enum PendingGenerationStore {
    private static let key = "com.flyingrtx.framemark.pendingGeneration"
    static func load() -> PendingGeneration? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(PendingGeneration.self, from: data)
    }
    static func save(_ generation: PendingGeneration) throws {
        guard load() == nil || load()?.taskID == generation.taskID else {
            throw ComfyUIError.invalidResponse("已有尚未结束的生成任务")
        }
        UserDefaults.standard.set(try JSONEncoder().encode(generation), forKey: key)
    }
    static func clear(taskID: String) {
        guard load()?.taskID == taskID else { return }
        UserDefaults.standard.removeObject(forKey: key)
    }
}

struct SubmissionReservation: Codable {
    let metadata: PendingGeneration
    var sentToServer: Bool
}

@MainActor
enum SubmissionReservationStore {
    private static let key = "com.flyingrtx.framemark.submissionReservation"
    static func load() -> SubmissionReservation? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(SubmissionReservation.self, from: data)
    }
    static func save(_ value: SubmissionReservation) throws {
        UserDefaults.standard.set(try JSONEncoder().encode(value), forKey: key)
    }
    static func clear() { UserDefaults.standard.removeObject(forKey: key) }
}

@MainActor
enum CompletedGenerationStore {
    private struct Receipt: Codable { let taskID: String; let projectID: UUID? }
    private static let key = "com.flyingrtx.framemark.completedGeneration"
    static func save(taskID: String, projectID: UUID?) {
        guard let data = try? JSONEncoder().encode(Receipt(taskID: taskID, projectID: projectID)) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }
    static func load() -> (taskID: String, projectID: UUID?)? {
        guard let data = UserDefaults.standard.data(forKey: key),
              let receipt = try? JSONDecoder().decode(Receipt.self, from: data) else { return nil }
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
    static func notifyCompleted(taskID: String) async {
        let content = UNMutableNotificationContent()
        content.title = "视频生成完成"
        content.body = "视频已保存到帧章资产库。"
        content.sound = .default
        let request = UNNotificationRequest(identifier: "framemark-generation-\(taskID)", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }
}

@MainActor
enum GenerationBackgroundMonitor {
    static let taskIdentifier = "com.flyingrtx.framemark.generation-monitor"

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: nil) { task in
            guard let task = task as? BGProcessingTask else { task.setTaskCompleted(success: false); return }
            let box = BackgroundTaskBox(task)
            Task { @MainActor in handle(box) }
        }
    }

    static func schedule() {
        guard PendingGenerationStore.load() != nil else { return }
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskIdentifier)
        let request = BGProcessingTaskRequest(identifier: taskIdentifier)
        request.requiresNetworkConnectivity = true
        request.requiresExternalPower = false
        do { try BGTaskScheduler.shared.submit(request) }
        catch { NSLog("无法安排生成恢复任务：%@", error.localizedDescription) }
    }

    private static func handle(_ box: BackgroundTaskBox) {
        let worker = Task { @MainActor in
            var completed = false
            defer {
                if !completed { schedule() }
                box.task.setTaskCompleted(success: completed && !Task.isCancelled)
            }
            while !Task.isCancelled {
                do {
                    if try await GenerationCoordinator.shared.processPendingGeneration() { completed = true; return }
                } catch is CancellationError { return }
                catch { NSLog("后台任务暂未完成，保留恢复状态：%@", error.localizedDescription) }
                do { try await Task.sleep(for: .seconds(15)) }
                catch { return }
            }
        }
        box.task.expirationHandler = {
            worker.cancel()
            Task { @MainActor in GenerationCoordinator.shared.cancelBackgroundWork() }
        }
    }
}

private final class BackgroundTaskBox: @unchecked Sendable {
    let task: BGProcessingTask
    init(_ task: BGProcessingTask) { self.task = task }
}

@MainActor
final class FrameMarkAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        GenerationBackgroundMonitor.register()
        return true
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        GenerationCoordinator.shared.pauseForegroundPolling()
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        GenerationCoordinator.shared.resume()
    }

    func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
        Task { await VideoThumbnailCache.shared.removeMemoryImages() }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .badge])
    }
}
