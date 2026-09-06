import BackgroundTasks
import Foundation
import UIKit
import UserNotifications

@MainActor
enum PendingGenerationStore {
    static func load() -> PendingGeneration? { try? GenerationJournal().loadPending() }
}

@MainActor
enum CompletedGenerationStore {
    private struct Receipt: Codable { let taskID: String; let projectID: UUID? }
    private static let key = "com.flyingrtx.framemark.completedGeneration"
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
        guard GenerationCoordinator.shared.canMonitor else { return }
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
            while !Task.isCancelled, GenerationCoordinator.shared.canMonitor {
                do {
                    if try await GenerationCoordinator.shared.processPendingGeneration() { completed = true; return }
                } catch is CancellationError { return }
                catch {
                    if !GenerationCoordinator.shared.canMonitor { return }
                    NSLog("后台任务暂未完成，保留恢复状态：%@", error.localizedDescription)
                }
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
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
    func applicationDidEnterBackground(_ application: UIApplication) { GenerationCoordinator.shared.pauseForegroundPolling() }
    func applicationDidBecomeActive(_ application: UIApplication) { GenerationCoordinator.shared.resume() }
    func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
        Task { await VideoThumbnailCache.shared.removeMemoryImages() }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .badge])
    }
}
