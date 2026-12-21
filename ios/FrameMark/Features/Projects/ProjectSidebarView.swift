import SwiftUI

struct ProjectSidebarView: View {
    var onProjectSelected: () -> Void = {}
    var onShowLibrary: (GenerationLibrarySection) -> Void = { _ in }
    var onClose: () -> Void = {}
    var showsNavigationToolbar = true

    @EnvironmentObject private var projectStore: ProjectStore
    @EnvironmentObject private var history: GenerationHistoryStore
    @EnvironmentObject private var workspaceDrafts: CreationWorkspaceStore
    @ObservedObject private var generationCoordinator = GenerationCoordinator.shared
    @State private var showingNewProject = false
    @State private var newProjectName = ""
    @State private var editingProject: FrameMarkProject?
    @State private var editedProjectName = ""
    @State private var deletingProject: FrameMarkProject?

    private var currentHistoryCount: Int {
        history.records(for: projectStore.selectedProjectID).count
    }

    var body: some View {
        Group {
            if showsNavigationToolbar {
                projectList
            } else {
                drawerContent
            }
        }
        .alert("新建项目", isPresented: $showingNewProject) {
            TextField("项目名称", text: $newProjectName)
            Button("取消", role: .cancel) {}
            Button("创建") { projectStore.create(name: newProjectName) }
        } message: {
            Text("新生成的视频会归档到该项目。")
        }
        .alert("重命名项目", isPresented: Binding(
            get: { editingProject != nil },
            set: { if !$0 { editingProject = nil } }
        )) {
            TextField("项目名称", text: $editedProjectName)
            Button("取消", role: .cancel) { editingProject = nil }
            Button("保存") {
                if let editingProject { projectStore.rename(editingProject, to: editedProjectName) }
                editingProject = nil
            }
        }
        .confirmationDialog(
            "删除「\(deletingProject?.name ?? "")」？",
            isPresented: Binding(get: { deletingProject != nil }, set: { if !$0 { deletingProject = nil } }),
            titleVisibility: .visible
        ) {
            Button("删除项目", role: .destructive) {
                guard let deletingProject else { return }
                self.deletingProject = nil
                Task {
                    do { try await projectStore.delete(deletingProject, history: history, drafts: workspaceDrafts) }
                    catch { history.errorMessage = error.localizedDescription }
                }
            }
        } message: {
            Text("生成记录会转移到相邻项目，草稿会归档保留。生成任务未结束时不能删除项目。")
        }
    }

    private var projectList: some View {
        List(selection: $projectStore.selectedProjectID) {
            Section("创作") {
                Button { onShowLibrary(.records) } label: {
                    Label("生成记录（\(currentHistoryCount)）", systemImage: "list.bullet.rectangle")
                }
                .foregroundStyle(FrameMarkTheme.cinematicText)
                Button { onShowLibrary(.assets) } label: {
                    Label("资产库（\(currentHistoryCount)）", systemImage: "square.grid.2x2")
                }
                .foregroundStyle(FrameMarkTheme.cinematicText)
            }

            Section("项目") {
                ForEach(projectStore.projects) { project in
                    Label(project.name, systemImage: project.id == projectStore.selectedProjectID ? "folder.fill" : "folder")
                        .tag(project.id)
                        .contextMenu { projectContextMenu(project) }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(FrameMarkTheme.cinematicBackground)
        .navigationTitle("帧章")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    newProjectName = ""
                    showingNewProject = true
                } label: {
                    Label("新建项目", systemImage: "plus")
                }
                .foregroundStyle(FrameMarkTheme.gold)
            }
        }
    }

    private var drawerContent: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Image("AppLogo")
                    .resizable()
                    .scaledToFill()
                .frame(width: 44, height: 44)
                    .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 13, style: .continuous)
                            .stroke(FrameMarkTheme.cinematicLine, lineWidth: 1)
                    }

                VStack(alignment: .leading) {
                    Text("帧章")
                        .font(.system(size: 22, weight: .bold, design: .serif))
                        .foregroundStyle(FrameMarkTheme.cinematicText)
                }
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(FrameMarkTheme.cinematicMuted)
                        .frame(width: 36, height: 36)
                        .background(FrameMarkTheme.cinematicRaised)
                        .clipShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭侧边栏")
            }
            .padding(.horizontal, 18)
            .padding(.top, 18)
            .padding(.bottom, 20)

            VStack(spacing: 8) {
                libraryButton(
                    section: .records,
                    subtitle: "当前项目 · \(currentHistoryCount) 条记录"
                )
                libraryButton(
                    section: .assets,
                    subtitle: "浏览、收藏与复用视频资产"
                )
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 22)

            HStack {
                Text("项目")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(FrameMarkTheme.cinematicMuted)
                    .textCase(.uppercase)
                Spacer()
                Button {
                    newProjectName = ""
                    showingNewProject = true
                } label: {
                    Label("新建", systemImage: "plus")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(FrameMarkTheme.gold)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 8)

            ScrollView {
                LazyVStack(spacing: 7) {
                    ForEach(projectStore.projects) { project in
                        projectButton(project)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 28)
            }
            .scrollIndicators(.hidden)
        }
    }

    private func libraryButton(section: GenerationLibrarySection, subtitle: String) -> some View {
        Button { onShowLibrary(section) } label: {
            HStack(spacing: 13) {
                Image(systemName: section.systemImage)
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(FrameMarkTheme.primaryButtonText)
                    .frame(width: 40, height: 40)
                    .background(FrameMarkTheme.gold)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(section.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(FrameMarkTheme.cinematicText)
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(FrameMarkTheme.cinematicMuted)
                        .lineLimit(1)
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(FrameMarkTheme.cinematicMuted)
            }
            .padding(10)
            .background(FrameMarkTheme.cinematicRaised)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(FrameMarkTheme.cinematicLine, lineWidth: 1)
            }
        }
        .buttonStyle(.plain)
    }

    private func projectButton(_ project: FrameMarkProject) -> some View {
        Button {
            projectStore.selectedProjectID = project.id
            onProjectSelected()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: project.id == projectStore.selectedProjectID ? "folder.fill" : "folder")
                    .font(.system(size: 17, weight: .medium))
                Text(project.name)
                    .font(.body.weight(.medium))
                    .lineLimit(1)
                Spacer()
                Text("\(history.records(for: project.id).count)")
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .foregroundStyle(FrameMarkTheme.cinematicMuted)
                if project.id == projectStore.selectedProjectID {
                    Image(systemName: "checkmark")
                        .font(.system(size: 13, weight: .bold))
                }
            }
            .foregroundStyle(project.id == projectStore.selectedProjectID ? FrameMarkTheme.gold : FrameMarkTheme.cinematicText)
            .padding(.horizontal, 14)
            .frame(height: 56)
            .background(project.id == projectStore.selectedProjectID ? FrameMarkTheme.gold.opacity(0.12) : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .contextMenu { projectContextMenu(project) }
    }

    @ViewBuilder
    private func projectContextMenu(_ project: FrameMarkProject) -> some View {
        Button("重命名", systemImage: "pencil") {
            editingProject = project
            editedProjectName = project.name
        }
        Button("删除项目", systemImage: "trash", role: .destructive) {
            deletingProject = project
        }
        .disabled(projectStore.projects.count == 1 || generationCoordinator.isBusy)
    }
}
