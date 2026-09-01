import ActivityKit
import Foundation

enum GenerationLiveActivityManager {
    private typealias GenerationActivity = Activity<GenerationActivityAttributes>

    static func start(for pending: PendingGeneration) async {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        if GenerationActivity.activities.contains(where: { $0.attributes.taskID == pending.taskID }) { return }

        await end(taskID: pending.taskID, phase: .failed, status: "已被新的生成任务替换", dismissImmediately: true)
        let attributes = GenerationActivityAttributes(
            taskID: pending.taskID,
            startedAt: pending.createdAt,
            estimatedDuration: estimatedDuration(for: pending)
        )
        let state = GenerationActivityAttributes.ContentState(
            phase: .queued,
            progress: 0.02,
            status: "任务已进入队列",
            updatedAt: .now
        )
        do {
            _ = try GenerationActivity.request(
                attributes: attributes,
                content: ActivityContent(state: state, staleDate: nil),
                pushType: nil
            )
        } catch {
            NSLog("无法启动生成实时活动：\(error.localizedDescription)")
        }
    }

    static func update(taskID: String, progress: Double?, status: String, phase: GenerationActivityAttributes.ContentState.Phase = .generating) async {
        for activity in GenerationActivity.activities where activity.attributes.taskID == taskID {
            let resolvedProgress = progress.map { min(1, max(0, $0)) } ?? activity.content.state.progress
            let content = ActivityContent(
                state: GenerationActivityAttributes.ContentState(
                    phase: phase,
                    progress: resolvedProgress,
                    status: status,
                    updatedAt: Date()
                ),
                staleDate: nil
            )
            await activity.update(content)
        }
    }

    static func complete(taskID: String) async {
        await end(taskID: taskID, phase: .completed, status: "视频已保存到生成历史", dismissImmediately: false)
    }

    static func fail(taskID: String, message: String) async {
        await end(taskID: taskID, phase: .failed, status: message, dismissImmediately: true)
    }

    private static func end(
        taskID: String,
        phase: GenerationActivityAttributes.ContentState.Phase,
        status: String,
        dismissImmediately: Bool
    ) async {
        let content = ActivityContent(
            state: GenerationActivityAttributes.ContentState(
                phase: phase,
                progress: phase == .completed ? 1 : 0,
                status: status,
                updatedAt: Date()
            ),
            staleDate: nil
        )
        for activity in GenerationActivity.activities where activity.attributes.taskID == taskID {
            await activity.end(content, dismissalPolicy: dismissImmediately ? .immediate : .default)
        }
    }

    private static func estimatedDuration(for pending: PendingGeneration) -> TimeInterval {
        let secondsPerVideoSecond = pending.useLightningLoRA ? 14.0 : 35.0
        let resolutionMultiplier = pending.megapixels > 0.3 ? 1.7 : 1.0
        return max(
            pending.useLightningLoRA ? 90.0 : 180.0,
            Double(pending.durationSeconds) * secondsPerVideoSecond * resolutionMultiplier
        )
    }
}
