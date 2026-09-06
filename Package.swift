// swift-tools-version: 6.0
import PackageDescription

// Compile actual repository, coordinator and media sources for isolated offline regression tests.
// UIKit/HTTP/Keychain/LiveActivity adapters remain part of the shipping Xcode target only.
let package = Package(
    name: "FrameMarkCore",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "FrameMarkCore", path: "FrameMark", exclude: [
            "App", "Assets.xcassets", "Design", "FrameMark.entitlements",
            "Features/History", "Features/Projects", "Features/Quick", "Features/Root", "Features/Settings", "Features/Chapters",
            "Features/Shared/StableVideoPlayer.swift",
            "en.lproj", "zh-Hans.lproj", "zh-Hant.lproj", "Models/ReferenceAssets.swift",
            "Core/AppearanceSettings.swift", "Core/BackgroundGenerationMonitor.swift",
            "Core/ComfyUIClient.swift", "Core/ComfyUISettings.swift", "Core/CreationWorkspaceStore.swift",
            "Core/FrameMarkAuthSession.swift", "Core/GenerationActivityAttributes.swift",
            "Core/GenerationCoordinator+Live.swift", "Core/GenerationHistoryStore.swift",
            "Core/GenerationLiveActivity.swift", "Core/LanguageSettings.swift", "Core/ProjectStore.swift",
            "Core/PromptOptimizerClient.swift", "Core/PromptOptimizerSettings.swift"
        ], sources: [
            "Models/GenerationModels.swift", "Core/HistoryRepository.swift", "Core/ComfyHistoryParser.swift",
            "Core/CoalescingWorkQueue.swift", "Core/ImageDownsampler.swift", "Core/ThumbnailIdentity.swift",
            "Core/WorkspaceRepository.swift", "Core/GenerationRuntime.swift", "Core/GenerationCoordinator.swift",
            "Features/Shared/VideoThumbnailCache.swift", "Core/PerformanceTrace.swift",
            "Models/LifeChapter.swift", "Core/ChapterRepository.swift", "Core/ChapterFramePainter.swift", "Core/ChapterMovieRenderer.swift"
        ]),
        .testTarget(name: "FrameMarkCoreTests", dependencies: ["FrameMarkCore"], path: "Tests/FrameMarkCoreTests")
    ]
)
