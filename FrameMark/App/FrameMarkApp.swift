import SwiftUI

@main
struct FrameMarkApp: App {
    @UIApplicationDelegateAdaptor(FrameMarkAppDelegate.self) private var appDelegate
    @StateObject private var comfySettings = ComfyUISettings()
    @StateObject private var appearance = AppearanceSettings()
    @StateObject private var promptOptimizerSettings = PromptOptimizerSettings()
    @StateObject private var generationHistory = GenerationHistoryStore()
    @StateObject private var projectStore = ProjectStore()
    @StateObject private var workspaceDrafts = CreationWorkspaceStore()
    @StateObject private var authSession = FrameMarkAuthSession()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(comfySettings)
                .environmentObject(appearance)
                .environmentObject(promptOptimizerSettings)
                .environmentObject(generationHistory)
                .environmentObject(projectStore)
                .environmentObject(workspaceDrafts)
                .environmentObject(authSession)
                .preferredColorScheme(appearance.preferredColorScheme)
                .task { await authSession.restore() }
        }
    }
}
