import SwiftUI

struct RootView: View {
    @EnvironmentObject private var comfySettings: ComfyUISettings
    @State private var showingSettings = false
    @State private var showingHistory = false

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(colors: [FrameMarkTheme.gradientTop, FrameMarkTheme.cinematicBackground, FrameMarkTheme.gradientBottom], startPoint: .topLeading, endPoint: .bottomTrailing)
                    .ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        header
                        H3ReferenceCreateView()
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .padding(.bottom, 28)
                }
                .scrollIndicators(.hidden)
            }
            .sheet(isPresented: $showingSettings) {
                ComfySettingsView()
            }
            .sheet(isPresented: $showingHistory) {
                GenerationHistoryView()
            }
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            BrandMark(inverted: true)
            Spacer(minLength: 4)
            HStack(spacing: 6) {
                Circle()
                    .fill(comfySettings.configuration == nil ? FrameMarkTheme.cinematicMuted : Color.green)
                    .frame(width: 7, height: 7)
                Text(comfySettings.configuration == nil ? "未连接" : "ComfyUI")
                    .font(.caption.weight(.semibold))
            }
            .foregroundStyle(FrameMarkTheme.cinematicMuted)
            .padding(.horizontal, 11).padding(.vertical, 9)
            .background(FrameMarkTheme.cinematicSurface)
            .clipShape(Capsule())
            .overlay { Capsule().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
            Button { showingHistory = true } label: {
                Image(systemName: "clock.arrow.circlepath")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(FrameMarkTheme.gold)
                    .frame(width: 42, height: 42)
                    .background(FrameMarkTheme.cinematicSurface)
                    .clipShape(Circle())
                    .overlay { Circle().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("生成历史")
            Button { showingSettings = true } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(FrameMarkTheme.gold)
                    .frame(width: 42, height: 42)
                    .background(FrameMarkTheme.cinematicSurface)
                    .clipShape(Circle())
                    .overlay { Circle().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("ComfyUI 连接设置")
        }
    }
}
