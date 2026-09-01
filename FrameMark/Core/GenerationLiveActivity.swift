import ActivityKit
import Foundation

enum GenerationLiveActivityManager {
    private typealias GenerationActivity = Activity<GenerationActivityAttributes>

    static func start(for pending: PendingGeneration) async {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let activities = GenerationActivity.activities
        let matchingActivities = activities.filter { $0.attributes.taskID == pending.taskID }
        for activity in activities where activity.attributes.taskID != pending.taskID {
            await end(
                activity: activity,
                phase: .failed,
                status: "已被新的生成任务替换",
                dismissImmediately: true
            )
        }

        let attributes = GenerationActivityAttributes(
            taskID: pending.taskID,
            startedAt: pending.createdAt,
            estimatedDuration: estimatedDuration(for: pending)
        )
        if !matchingActivities.isEmpty {
            for activity in matchingActivities {
                let state = GenerationActivityAttributes.ContentState(
                    phase: .generating,
                    progress: max(
                        activity.content.state.progress,
                        estimatedProgress(for: activity.attributes, at: .now)
                    ),
                    status: "正在生成视频",
                    updatedAt: .now
                )
                await activity.update(
                    ActivityContent(
                        state: state,
                        staleDate: estimatedEndDate(for: activity.attributes)
                    )
                )
            }
            return
        }

        let state = GenerationActivityAttributes.ContentState(
            phase: .generating,
            progress: estimatedProgress(for: attributes, at: .now),
            status: "正在生成视频",
            updatedAt: .now
        )
        let content = ActivityContent(state: state, staleDate: estimatedEndDate(for: attributes))

        do {
            _ = try GenerationActivity.request(
                attributes: attributes,
                content: content,
                pushType: nil
            )
        } catch {
            NSLog("无法启动生成实时活动：\(error.localizedDescription)")
        }
    }

    static func update(taskID: String, progress: Double?, status: String, phase: GenerationActivityAttributes.ContentState.Phase = .generating) async {
        for activity in GenerationActivity.activities where activity.attributes.taskID == taskID {
            let requestedProgress = progress.map { min(1, max(0, $0)) }
                ?? estimatedProgress(for: activity.attributes, at: .now)
            let resolvedProgress = max(activity.content.state.progress, requestedProgress)
            let content = ActivityContent(
                state: GenerationActivityAttributes.ContentState(
                    phase: phase,
                    progress: resolvedProgress,
                    status: status,
                    updatedAt: Date()
                ),
                staleDate: estimatedEndDate(for: activity.attributes)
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
        for activity in GenerationActivity.activities where activity.attributes.taskID == taskID {
            await end(
                activity: activity,
                phase: phase,
                status: status,
                dismissImmediately: dismissImmediately
            )
        }
    }

    private static func end(
        activity: GenerationActivity,
        phase: GenerationActivityAttributes.ContentState.Phase,
        status: String,
        dismissImmediately: Bool
    ) async {
        let content = ActivityContent(
            state: GenerationActivityAttributes.ContentState(
                phase: phase,
                progress: phase == .completed ? 1 : activity.content.state.progress,
                status: status,
                updatedAt: .now
            ),
            staleDate: nil
        )
        await activity.end(content, dismissalPolicy: dismissImmediately ? .immediate : .default)
    }

    private static func estimatedProgress(
        for attributes: GenerationActivityAttributes,
        at date: Date
    ) -> Double {
        let elapsed = max(0, date.timeIntervalSince(attributes.startedAt))
        return min(0.95, max(0.02, elapsed / max(1, attributes.estimatedDuration) * 0.9))
    }

    private static func estimatedEndDate(for attributes: GenerationActivityAttributes) -> Date {
        max(
            attributes.startedAt.addingTimeInterval(attributes.estimatedDuration * (0.95 / 0.9)),
            Date.now.addingTimeInterval(60)
        )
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
