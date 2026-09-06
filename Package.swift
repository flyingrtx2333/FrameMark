// swift-tools-version: 6.0
import PackageDescription

// Offline regression tests compile the actual Foundation domain/repository sources.
// The shipping iOS app remains built by FrameMark.xcodeproj.
let package = Package(
    name: "FrameMarkCore",
    platforms: [.macOS(.v13)],
    targets: [
        .target(
            name: "FrameMarkCore",
            path: "FrameMark",
            exclude: [
                "App", "Assets.xcassets", "Design", "Features", "FrameMark.entitlements",
                "en.lproj", "zh-Hans.lproj", "zh-Hant.lproj", "Models/ReferenceAssets.swift",
                "Core/AppearanceSettings.swift", "Core/BackgroundGenerationMonitor.swift",
                "Core/ComfyUIClient.swift", "Core/ComfyUISettings.swift", "Core/CreationWorkspaceStore.swift",
                "Core/FrameMarkAuthSession.swift", "Core/GenerationActivityAttributes.swift",
                "Core/GenerationCoordinator.swift", "Core/GenerationHistoryStore.swift",
                "Core/GenerationLiveActivity.swift", "Core/LanguageSettings.swift", "Core/ProjectStore.swift",
                "Core/PromptOptimizerClient.swift", "Core/PromptOptimizerSettings.swift"
            ],
            sources: ["Models/GenerationModels.swift", "Core/HistoryRepository.swift", "Core/ComfyHistoryParser.swift",
                      "Core/CoalescingWorkQueue.swift", "Core/ImageDownsampler.swift", "Core/ThumbnailIdentity.swift"]
        ),
        .testTarget(name: "FrameMarkCoreTests", dependencies: ["FrameMarkCore"], path: "Tests/FrameMarkCoreTests")
    ]
)
