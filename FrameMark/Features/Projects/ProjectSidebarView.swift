import SwiftUI

struct ProjectSidebarView: View {
    var onProjectSelected: () -> Void = {}
    var onShowHistory: () -> Void = {}
    var onClose: () -> Void = {}
    var showsNavigationToolbar = true

    @EnvironmentObject private var projectStore: ProjectStore
    @EnvironmentObject private var history: GenerationHistoryStore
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
                guard let deletingProject, let fallbackID = projectStore.delete(deletingProject) else { return }
                history.reassignRecords(from: deletingProject.id, to: fallbackID)
                self.deletingProject = nil
            }
        } message: {
            Text("生成记录会保留，并转移到相邻项目。")
        }
    }

    private var projectList: some View {
        List(selection: $projectStore.selectedProjectID) {
            Section("创作") {
                Button(action: onShowHistory) {
                    Label("生成历史（\(currentHistoryCount)）", systemImage: "clock.arrow.circlepath")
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
                ZStack {
                    RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .fill(FrameMarkTheme.gold)
                    Image(systemName: "film.stack.fill")
                        .font(.system(size: 18, weight: .bold))
                        .foregroundStyle(FrameMarkTheme.primaryButtonText)
                }
                .frame(width: 44, height: 44)

                VStack(alignment: .leading, spacing: 2) {
                    Text("帧章")
                        .font(.system(size: 22, weight: .bold, design: .serif))
                        .foregroundStyle(FrameMarkTheme.cinematicText)
                    Text("项目与生成记录")
                        .font(.caption)
                        .foregroundStyle(FrameMarkTheme.cinematicMuted)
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

            Button(action: onShowHistory) {
                HStack(spacing: 13) {
                    Image(systemName: "clock.arrow.circlepath")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(FrameMarkTheme.primaryButtonText)
                        .frame(width: 42, height: 42)
                        .background(FrameMarkTheme.gold)
                        .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
                    VStack(alignment: .leading, spacing: 3) {
                        Text("生成历史")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(FrameMarkTheme.cinematicText)
                        Text("当前项目 · \(currentHistoryCount) 条记录")
                            .font(.caption)
                            .foregroundStyle(FrameMarkTheme.cinematicMuted)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(FrameMarkTheme.cinematicMuted)
                }
                .padding(12)
                .background(FrameMarkTheme.cinematicRaised)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .stroke(FrameMarkTheme.cinematicLine, lineWidth: 1)
                }
            }
            .buttonStyle(.plain)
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
        .disabled(projectStore.projects.count == 1)
    }
}
