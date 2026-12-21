import UIKit

extension GenerationCoordinator {
    static let shared = GenerationCoordinator(journal: GenerationJournal(), runtime: .live)
}

extension GenerationRuntime {
    static var live: Self {
        Self(
            upload: { data, configuration in
                try await ComfyUIClient(configuration: configuration).uploadReference(
                    data: data, fileName: "framemark-image-\(UUID()).jpg", contentType: "image/jpeg")
            },
            queue: { snapshot, references, submissionID, configuration in
                let request = ComfyH3Request(prompt: snapshot.prompt, durationSeconds: snapshot.durationSeconds,
                    aspectRatio: snapshot.aspectRatio, megapixels: snapshot.megapixels,
                    referenceMode: snapshot.referenceMode, useLightningLoRA: snapshot.useLightningLoRA, seed: snapshot.seed)
                return try await ComfyUIClient(configuration: configuration).queueH3Video(
                    request, imageReferences: references, audioReferences: [], submissionID: submissionID)
            },
            output: { try await ComfyUIClient(configuration: $0.configuration).outputFile(for: $0.taskID) },
            download: { file, pending in try await ComfyUIClient(configuration: pending.configuration).downloadOutput(for: file) },
            outputURL: { file, pending in ComfyUIClient(configuration: pending.configuration).outputURL(for: file) },
            refreshSession: { try await FrameMarkAuthSession.shared.refreshForGeneration() },
            isForeground: { UIApplication.shared.applicationState != .background },
            schedule: { GenerationBackgroundMonitor.schedule() },
            started: { pending in
                await GenerationLiveActivityManager.start(for: pending)
                await GenerationNotifications.requestAuthorization()
            },
            completed: { pending in
                await GenerationLiveActivityManager.complete(taskID: pending.taskID)
                if UIApplication.shared.applicationState != .active {
                    await GenerationNotifications.notifyCompleted(taskID: pending.taskID)
                }
            },
            failed: { await GenerationLiveActivityManager.fail(taskID: $0.taskID, message: "服务器确认生成失败") },
            progress: { pending, progress in
                await GenerationLiveActivityManager.update(taskID: pending.taskID, progress: progress, status: "正在生成视频")
            }
        )
    }
}
