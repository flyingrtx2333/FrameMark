import SwiftUI

struct RootView: View {
    @EnvironmentObject private var comfySettings: ComfyUISettings
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var showingSettings = false
    @State private var showingHistory = false
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    @State private var showingProjectDrawer = false

    var body: some View {
        Group {
            if horizontalSizeClass == .compact {
                compactLayout
            } else {
                regularLayout
            }
        }
        .statusBarHidden(horizontalSizeClass == .compact)
        .sheet(isPresented: $showingSettings) {
            ComfySettingsView()
        }
        .sheet(isPresented: $showingHistory) {
            GenerationHistoryView()
        }
    }

    private var regularLayout: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            ProjectSidebarView(onShowHistory: { showingHistory = true })
        } detail: {
            NavigationStack {
                creationWorkspace
            }
        }
        .navigationSplitViewStyle(.balanced)
    }

    private var compactLayout: some View {
        NavigationStack {
            ZStack(alignment: .leading) {
                creationWorkspace
                    .offset(x: showingProjectDrawer ? 18 : 0)
                    .scaleEffect(showingProjectDrawer ? 0.988 : 1, anchor: .trailing)
                    .allowsHitTesting(!showingProjectDrawer)

                projectDrawer
                    .zIndex(2)
            }
            .animation(.spring(response: 0.42, dampingFraction: 0.86), value: showingProjectDrawer)
        }
    }

    private var creationWorkspace: some View {
        ZStack {
            LinearGradient(
                colors: [FrameMarkTheme.gradientTop, FrameMarkTheme.cinematicBackground, FrameMarkTheme.gradientBottom],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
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
    }

    private var projectDrawer: some View {
        GeometryReader { proxy in
            let drawerWidth = min(326, proxy.size.width * 0.84)

            ZStack(alignment: .leading) {
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { closeProjectDrawer() }

                ProjectSidebarView(
                    onProjectSelected: closeProjectDrawer,
                    onShowHistory: openHistoryFromDrawer,
                    onClose: closeProjectDrawer,
                    showsNavigationToolbar: false
                )
                .frame(width: drawerWidth)
                .frame(maxHeight: .infinity)
                .background {
                    LinearGradient(
                        colors: [FrameMarkTheme.cinematicSurface, FrameMarkTheme.cinematicBackground],
                        startPoint: .top,
                        endPoint: .bottomTrailing
                    )
                }
                .clipShape(
                    UnevenRoundedRectangle(
                        topLeadingRadius: 0,
                        bottomLeadingRadius: 0,
                        bottomTrailingRadius: 26,
                        topTrailingRadius: 26,
                        style: .continuous
                    )
                )
                .overlay(alignment: .trailing) {
                    Rectangle()
                        .fill(FrameMarkTheme.gold.opacity(0.22))
                        .frame(width: 1)
                        .padding(.vertical, 24)
                }
                .shadow(color: FrameMarkTheme.ink.opacity(0.2), radius: 20, x: 10)
                .offset(x: showingProjectDrawer ? 0 : -drawerWidth - 24)
                .gesture(
                    DragGesture(minimumDistance: 12)
                        .onEnded { value in
                            if value.translation.width < -44 { closeProjectDrawer() }
                        }
                )
            }
        }
        .allowsHitTesting(showingProjectDrawer)
        .accessibilityHidden(!showingProjectDrawer)
    }

    private func closeProjectDrawer() {
        withAnimation(.spring(response: 0.4, dampingFraction: 0.88)) {
            showingProjectDrawer = false
        }
    }

    private func openHistoryFromDrawer() {
        closeProjectDrawer()
        showingHistory = true
    }

    private var header: some View {
        HStack(spacing: 12) {
            if horizontalSizeClass == .compact {
                Button {
                    withAnimation(.spring(response: 0.4, dampingFraction: 0.84)) {
                        showingProjectDrawer = true
                    }
                } label: {
                    Image(systemName: "sidebar.left")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(FrameMarkTheme.gold)
                        .frame(width: 42, height: 42)
                        .background(FrameMarkTheme.cinematicSurface)
                        .clipShape(Circle())
                        .overlay { Circle().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("打开项目与历史")
            }
            if horizontalSizeClass != .compact {
                BrandMark(inverted: true)
            }
            Spacer(minLength: 4)
            HStack(spacing: 6) {
                Circle()
                    .fill(comfySettings.configuration == nil ? FrameMarkTheme.cinematicMuted : Color.green)
                    .frame(width: 7, height: 7)
                Text(comfySettings.configuration == nil ? "未连接" : "ComfyUI")
                    .font(.caption.weight(.semibold))
            }
            .foregroundStyle(FrameMarkTheme.cinematicMuted)
            .padding(.horizontal, 11)
            .padding(.vertical, 9)
            .background(FrameMarkTheme.cinematicSurface)
            .clipShape(Capsule())
            .overlay { Capsule().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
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
