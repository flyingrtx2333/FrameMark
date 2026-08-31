import SwiftUI

@main
struct FrameMarkApp: App {
    @StateObject private var comfySettings = ComfyUISettings()
    @StateObject private var appearance = AppearanceSettings()
    @StateObject private var promptOptimizerSettings = PromptOptimizerSettings()
    @StateObject private var generationHistory = GenerationHistoryStore()
    @StateObject private var projectStore = ProjectStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(comfySettings)
                .environmentObject(appearance)
                .environmentObject(promptOptimizerSettings)
                .environmentObject(generationHistory)
                .environmentObject(projectStore)
                .preferredColorScheme(appearance.preferredColorScheme)
        }
    }
}
