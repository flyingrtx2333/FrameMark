import AVKit
import PhotosUI
import SwiftUI
import UIKit

private enum CreationLayout {
    static let videoHeight: CGFloat = 290
    static let promptEditorHeight: CGFloat = 210
    static let promptCanvasHeight: CGFloat = 350
    static let controlHeight: CGFloat = 45
    static let controlStripHeight: CGFloat = 53
    static let generationButtonHeight: CGFloat = 56
}

struct H3ReferenceCreateView: View {
    private enum FocusedField: Hashable {
        case idea
    }

    private enum FailureOperation {
        case promptOptimization
        case videoGeneration
        case referenceImage
    }

    @EnvironmentObject private var comfySettings: ComfyUISettings
    @FocusState private var focusedField: FocusedField?
    @EnvironmentObject private var promptOptimizerSettings: PromptOptimizerSettings
    @EnvironmentObject private var generationHistory: GenerationHistoryStore
    @EnvironmentObject private var projectStore: ProjectStore
    @EnvironmentObject private var workspaceDrafts: CreationWorkspaceStore
    @EnvironmentObject private var authSession: FrameMarkAuthSession
    @Environment(\.scenePhase) private var scenePhase
    @State private var idea = ""
    @State private var ideaBeforeOptimization: String?
    @State private var optimizedIdea: String?
    @State private var referencePickerItems: [PhotosPickerItem] = []
    @State private var referenceImages: [SelectedReferenceImage] = []
    @State private var showingReferenceSourceOptions = false
    @State private var showingPhotoLibrary = false
    @State private var showingCamera = false
    @State private var showingHistoryFramePicker = false
    @State private var selectedHistoryRecordID: UUID?
    @State private var visibleHistoryRecords: [GenerationHistoryRecord] = []
    @State private var visibleHistoryRevision = 0
    @State private var durationSeconds = 5
    @State private var aspectRatio = "9:16 (Portrait Widescreen)"
    @State private var megapixels = 0.3
    @State private var referenceMode = "match"
    @State private var useLightningLoRA = false
    @ObservedObject private var generationCoordinator = GenerationCoordinator.shared
    @State private var draftProjectID: UUID?
    @State private var draftLoaded = false
    @State private var draftRecoveryMessage: String?
    @State private var optimizationToken = UUID()
    @State private var showingSubmissionUnlock = false
    @State private var recoveryTaskID = ""

    private var submitting: Bool { generationCoordinator.isBusy }
    private var stateMessage: String? { generationCoordinator.stateMessage }
    private var generationProgress: Double? { generationCoordinator.progress }
    @State private var errorTitle = "生成失败"
    @State private var errorMessage: String?
    @State private var outputURL: URL?
    @State private var optimizingPrompt = false
    @State private var isRestoringWorkspace = false
    @State private var workspaceRestoreToken = UUID()
    @State private var workspaceSaveTask: Task<Void, Never>?

    var body: some View {
        homeContent
            .onChange(of: referencePickerItems) { _, items in
                guard !items.isEmpty else { return }
                Task { await appendReferenceImages(from: items) }
            }
            .photosPicker(
                isPresented: $showingPhotoLibrary,
                selection: $referencePickerItems,
                maxSelectionCount: max(1, 9 - referenceImages.count),
                matching: .images
            )
            .sheet(isPresented: $showingCamera) {
                CameraImagePicker { image in
                    appendReferenceImage(image)
                }
                .ignoresSafeArea()
            }
            .sheet(isPresented: $showingHistoryFramePicker) {
                HistoryFramePickerView(
                    records: generationHistory.records(for: projectStore.selectedProjectID)
                ) { image in
                    appendReferenceImage(image)
                }
            }
            .onAppear {
                refreshVisibleHistoryRecords()
                normalizeSelectedHistoryPage()
                revealCompletedGenerationIfAvailable()
            }
            .task { await resumePendingGenerationIfNeeded() }
            .task(id: projectStore.selectedProjectID) { await restoreWorkspaceDraft() }
            .onChange(of: scenePhase, handleScenePhaseChange)
            .onChange(of: projectStore.selectedProjectID) { _, _ in
                saveWorkspaceDraftImmediately()
                optimizationToken = UUID()
                optimizingPrompt = false
                selectedHistoryRecordID = nil
                outputURL = nil
                refreshVisibleHistoryRecords()
                revealCompletedGenerationIfAvailable()
            }
            .onChange(of: generationHistory.records) { _, _ in
                refreshVisibleHistoryRecords()
                revealCompletedGenerationIfAvailable()
            }
            .onChange(of: generationCoordinator.phase) { _, phase in
                if phase == .completed {
                    generationHistory.reload()
                    revealCompletedGenerationIfAvailable()
                }
            }
            .onDisappear { saveWorkspaceDraftImmediately() }
            .onChange(of: idea) { _, value in
                if ideaBeforeOptimization != nil,
                   let optimizedIdea,
                   value != optimizedIdea,
                   !optimizingPrompt {
                    ideaBeforeOptimization = nil
                    self.optimizedIdea = nil
                }
                scheduleWorkspaceDraftSave()
            }
            .onChange(of: ideaBeforeOptimization) { _, _ in scheduleWorkspaceDraftSave() }
            .onChange(of: referenceImages.map(\.id)) { _, _ in saveWorkspaceDraftImmediately() }
            .onChange(of: durationSeconds) { _, _ in scheduleWorkspaceDraftSave() }
            .onChange(of: aspectRatio) { _, _ in scheduleWorkspaceDraftSave() }
            .onChange(of: megapixels) { _, _ in scheduleWorkspaceDraftSave() }
            .onChange(of: referenceMode) { _, _ in scheduleWorkspaceDraftSave() }
            .onChange(of: useLightningLoRA) { _, _ in scheduleWorkspaceDraftSave() }
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("收起键盘") { focusedField = nil }
                }
            }
    }

    private var homeContent: some View {
        VStack(spacing: 18) {
            CreationOutputCarousel(
                records: visibleHistoryRecords,
                recordsRevision: visibleHistoryRevision,
                selectedHistoryRecordID: selectedHistoryRecordID,
                submitting: submitting,
                stateMessage: stateMessage,
                onSelectionChange: { selectedHistoryRecordID = $0 }
            )
            .equatable()
            workflowPanel
                .disabled(isRestoringWorkspace || !draftLoaded)
            if let errorMessage { statusCard(icon: "exclamationmark.triangle.fill", title: errorTitle, detail: errorMessage, color: .red) }
            if let message = generationCoordinator.errorMessage {
                statusCard(icon: "exclamationmark.triangle.fill", title: "任务状态", detail: message, color: .orange)
            }
            if let message = generationHistory.errorMessage {
                statusCard(icon: "externaldrive.badge.exclamationmark", title: "存储异常", detail: message, color: .red)
            }
            if let message = draftRecoveryMessage {
                statusCard(icon: "doc.badge.exclamationmark", title: "草稿保护", detail: message, color: .orange)
                Button("重试读取草稿") { Task { await restoreWorkspaceDraft() } }
                    .disabled(isRestoringWorkspace)
            }
            if let message = workspaceDrafts.errorMessage {
                statusCard(icon: "externaldrive.badge.exclamationmark", title: "草稿保存异常", detail: message, color: .red)
            }
            if generationCoordinator.canRetryMonitoring {
                Button("继续原任务（不重新生成）") { generationCoordinator.retryPending() }
            }
            if generationCoordinator.hasUncertainSubmission { submissionRecoveryPanel }
        }
    }

    private var submissionRecoveryPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            TextField("服务端任务 UUID", text: $recoveryTaskID)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .textFieldStyle(.roundedBorder)
            Button("使用任务 ID 恢复监控") {
                do { try generationCoordinator.recoverUnknownSubmission(taskID: recoveryTaskID) }
                catch { errorTitle = "恢复任务"; errorMessage = error.localizedDescription }
            }
            Button("服务端已确认未接收此任务") { showingSubmissionUnlock = true }
                .foregroundStyle(.orange)
        }
        .cinematicPanel()
        .confirmationDialog("确认服务端未接收任务？", isPresented: $showingSubmissionUnlock, titleVisibility: .visible) {
            Button("已确认，解除提交锁定", role: .destructive) { generationCoordinator.acknowledgeUnknownSubmission() }
        } message: {
            Text("解除锁定不会取消服务器任务。若原任务仍在运行，再次生成可能产生重复任务和额外费用。")
        }
    }

    @ViewBuilder
    private var referenceSourceButtons: some View {
        Button("相机", systemImage: "camera") {
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                showingCamera = true
            } else {
                errorTitle = "无法添加参考图"
                errorMessage = "此设备无法使用相机"
            }
        }
        Button("相册", systemImage: "photo.on.rectangle") {
            showingPhotoLibrary = true
        }
        Button("从资产库中选择", systemImage: "square.grid.2x2") {
            showingHistoryFramePicker = true
        }
        Button("取消", role: .cancel) {}
    }

    private func handleScenePhaseChange(_: ScenePhase, _ phase: ScenePhase) {
        if phase == .active {
            generationHistory.reload()
            refreshVisibleHistoryRecords()
            revealCompletedGenerationIfAvailable()
            Task {
                await authSession.refreshQuota()
                await resumePendingGenerationIfNeeded()
                generationHistory.reload()
                refreshVisibleHistoryRecords()
                revealCompletedGenerationIfAvailable()
            }
        } else if phase == .background {
            saveWorkspaceDraftImmediately()
            if PendingGenerationStore.load() != nil {
                GenerationBackgroundMonitor.schedule()
            }
        }
    }

    private var workflowPanel: some View {
        VStack(alignment: .leading, spacing: 11) {
            promptCanvas

            ScrollView(.horizontal) {
                HStack(spacing: 9) {
                controlMenu(title: "\(durationSeconds) 秒", icon: "timer") {
                    ForEach([5, 8, 10, 12, 15], id: \.self) { seconds in
                        Button("\(seconds) 秒") { durationSeconds = seconds }
                    }
                }
                controlMenu(title: aspectRatio.hasPrefix("9:16") ? "竖屏 9:16" : "横屏 16:9", icon: "aspectratio") {
                    Button("竖屏 9:16") { aspectRatio = "9:16 (Portrait Widescreen)" }
                    Button("横屏 16:9") { aspectRatio = "16:9 (Widescreen)" }
                }
                controlMenu(title: megapixels == 0.3 ? "0.3 MP" : "0.6 MP", icon: "rectangle.inset.filled") {
                    Button("0.3 MP") { megapixels = 0.3 }
                    Button("0.6 MP") { megapixels = 0.6 }
                }
                controlMenu(title: referenceMode == "match" ? "参考图匹配尺寸" : "参考图最高保真", icon: "person.crop.rectangle") {
                    Button("匹配尺寸") { referenceMode = "match" }
                    Button("最高保真") { referenceMode = "max" }
                }
                    Button { useLightningLoRA.toggle() } label: {
                        Label("极速 4 步", systemImage: useLightningLoRA ? "bolt.fill" : "bolt")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(useLightningLoRA ? FrameMarkTheme.primaryButtonText : FrameMarkTheme.cinematicText)
                            .padding(.horizontal, 14)
                            .frame(height: CreationLayout.controlHeight)
                            .background(useLightningLoRA ? AnyShapeStyle(vipGoldGradient) : AnyShapeStyle(vipSurfaceGradient))
                            .clipShape(Capsule())
                            .overlay { Capsule().stroke(FrameMarkTheme.cinematicLine, lineWidth: useLightningLoRA ? 0 : 1) }
                            .shadow(color: FrameMarkTheme.goldDeep.opacity(0.07), radius: 8, y: 4)
                    }
                    .buttonStyle(.plain)
                }
            }
            .scrollIndicators(.hidden)
            .frame(height: CreationLayout.controlStripHeight)

            generationButton
        }
        .contentShape(Rectangle())
        .onTapGesture { focusedField = nil }
    }

    private var promptCanvas: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("创作描述", systemImage: "text.bubble")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(FrameMarkTheme.cinematicText)
                Button {
                    focusedField = nil
                    idea = ""
                    ideaBeforeOptimization = nil
                    optimizedIdea = nil
                    errorMessage = nil
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.callout)
                        .foregroundStyle(FrameMarkTheme.cinematicMuted)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .disabled(idea.isEmpty || optimizingPrompt)
                .opacity(idea.isEmpty ? 0.35 : 1)
                .accessibilityLabel("清空创作描述")
                Spacer()
                Text("\(idea.count) / 3000").font(.caption2.monospacedDigit()).foregroundStyle(FrameMarkTheme.cinematicMuted)
            }
            ZStack(alignment: .topLeading) {
                TextEditor(text: $idea)
                    .frame(height: CreationLayout.promptEditorHeight).scrollContentBackground(.hidden)
                    .font(.body)
                    .foregroundStyle(FrameMarkTheme.cinematicText).tint(FrameMarkTheme.gold)
                    .focused($focusedField, equals: .idea)
                if idea.isEmpty {
                    Text("描述你想生成的画面。\n角色、动作、镜头、光线、氛围……")
                        .font(.callout)
                        .foregroundStyle(FrameMarkTheme.cinematicMuted.opacity(0.78))
                        .lineSpacing(3)
                        .padding(.horizontal, 5).padding(.vertical, 8).allowsHitTesting(false)
                }

            }
            .padding(4)
            .onChange(of: idea) { _, value in
                if value.count > 3000 { idea = String(value.prefix(3000)) }
            }
            HStack(spacing: 10) {
                referencePicker
                    .fixedSize()
                referenceTray
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                    .clipped()
                promptOptimizationButton
                    .fixedSize()
            }
        }
        .padding(16)
        .frame(height: CreationLayout.promptCanvasHeight)
        .background(vipSurfaceGradient)
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 26, style: .continuous).stroke(FrameMarkTheme.cinematicLine.opacity(0.92), lineWidth: 1) }
        .shadow(color: FrameMarkTheme.goldDeep.opacity(0.1), radius: 20, y: 10)
    }

    private var referencePicker: some View {
        let selectedCount = referenceImages.count
        return Button {
            focusedField = nil
            showingReferenceSourceOptions = true
        } label: {
            Image(systemName: "plus")
                .font(.title3.weight(.semibold))
                .foregroundStyle(FrameMarkTheme.gold)
                .frame(width: 44, height: 44)
            .background(vipSurfaceGradient)
            .clipShape(Circle())
            .overlay { Circle().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
            .shadow(color: FrameMarkTheme.goldDeep.opacity(0.1), radius: 8, y: 4)
            .overlay(alignment: .topTrailing) {
                if selectedCount > 0 {
                    Text("\(selectedCount)")
                        .font(.system(size: 9, weight: .bold, design: .monospaced))
                        .foregroundStyle(FrameMarkTheme.primaryButtonText)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(FrameMarkTheme.gold)
                        .clipShape(Circle())
                        .offset(x: 4, y: -4)
                }
            }
        }
        .buttonStyle(.plain)
        .confirmationDialog("添加参考图", isPresented: $showingReferenceSourceOptions, titleVisibility: .visible) {
            referenceSourceButtons
        }
        .disabled(selectedCount >= 9)
        .accessibilityLabel("添加参考图，最多 9 张")
    }

    @ViewBuilder
    private var referenceTray: some View {
        if !referenceImages.isEmpty {
            ScrollView(.horizontal) {
                HStack(spacing: 9) {
                    ForEach(referenceImages) { reference in
                        ZStack(alignment: .topTrailing) {
                            reference.image.resizable().scaledToFill()
                                .frame(width: 52, height: 52)
                                .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                            removeButton { referenceImages.removeAll { $0.id == reference.id } }
                        }
                    }

                }
                .padding(.horizontal, 2)
            }
            .scrollIndicators(.hidden)
        }
    }

    private func removeButton(action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "xmark.circle.fill")
                .font(.caption).foregroundStyle(FrameMarkTheme.cinematicText)
                .background(Circle().fill(FrameMarkTheme.cinematicBackground))
        }
        .buttonStyle(.plain)
        .padding(3)
    }

    private var promptOptimizationButton: some View {
        Button {
            focusedField = nil
            if let originalIdea = ideaBeforeOptimization {
                idea = originalIdea
                ideaBeforeOptimization = nil
                optimizedIdea = nil
                errorMessage = nil
            } else {
                Task { await optimizePrompt() }
            }
        } label: {
            ZStack {
                Circle()
                    .fill(vipSurfaceGradient)
                    .overlay { Circle().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
                    .shadow(color: FrameMarkTheme.goldDeep.opacity(0.1), radius: 8, y: 4)

                if optimizingPrompt {
                    ProgressView()
                        .controlSize(.small)
                        .tint(FrameMarkTheme.gold)
                } else {
                    Image(systemName: ideaBeforeOptimization == nil ? "sparkles" : "arrow.uturn.backward")
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(FrameMarkTheme.gold)
                }
            }
            .frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .disabled((idea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && ideaBeforeOptimization == nil) || optimizingPrompt)
        .accessibilityLabel(ideaBeforeOptimization == nil ? "AI 优化提示词" : "撤销 AI 优化")
    }

    private var generationButtonTitle: String {
        if generationCoordinator.phase == .awaitingLogin { return "等待登录，原任务已保留" }
        if generationCoordinator.phase == .storageBlocked { return "存储受阻，未重新生成" }
        if generationCoordinator.phase == .monitoringPaused { return "原任务监控已暂停" }
        if generationCoordinator.hasUncertainSubmission { return "提交结果待确认" }
        if generationCoordinator.phase == .retrying { return "连接恢复中" }
        guard submitting else { return "生成视频" }
        if let progress = generationProgress {
            if progress >= 1 { return "生成完成" }
            if progress >= 0.95 { return "正在下载视频" }
            let percentage = Int((min(0.95, max(0, progress)) * 100).rounded())
            return "生成中 \(percentage)%"
        }
        if let stateMessage, stateMessage.hasPrefix("正在上传参考图") {
            return stateMessage
        }
        return "正在提交任务"
    }

    private var generationButton: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                focusedField = nil
                Task { await submit() }
            } label: {
                ZStack {
                    Text(generationButtonTitle)
                        .fontWeight(.bold)

                    HStack(spacing: 8) {
                        if submitting { ProgressView().tint(FrameMarkTheme.primaryButtonText) }
                        Image(systemName: "sparkles")
                        Spacer()
                    }
                }
                .foregroundStyle(canSubmit || submitting ? FrameMarkTheme.primaryButtonText : FrameMarkTheme.cinematicMuted.opacity(0.72))
                .padding(.horizontal, 18)
                .frame(maxWidth: .infinity, minHeight: CreationLayout.generationButtonHeight, maxHeight: CreationLayout.generationButtonHeight)
                .contentShape(Rectangle())
                .background(generationButtonGradient)
                .clipShape(RoundedRectangle(cornerRadius: 19, style: .continuous))
                .overlay {
                    if submitting {
                        GenerationButtonShimmer()
                            .clipShape(RoundedRectangle(cornerRadius: 19, style: .continuous))
                    }
                }
                .overlay {
                    RoundedRectangle(cornerRadius: 19)
                        .stroke(FrameMarkTheme.cinematicLine.opacity(0.95), lineWidth: 1)
                }
                .shadow(color: FrameMarkTheme.goldDeep.opacity(canSubmit || submitting ? 0.18 : 0.08), radius: 14, y: 7)
            }
            .frame(maxWidth: .infinity, minHeight: CreationLayout.generationButtonHeight, maxHeight: CreationLayout.generationButtonHeight)
            .buttonStyle(.plain)
            .disabled(!canSubmit || submitting)

        }
        .frame(maxWidth: .infinity)
    }

    private func normalizeSelectedHistoryPage() {
        guard let selectedHistoryRecordID else { return }
        if !visibleHistoryRecords.contains(where: { $0.id == selectedHistoryRecordID }) {
            self.selectedHistoryRecordID = nil
        }
    }

    private func refreshVisibleHistoryRecords() {
        let updatedRecords = generationHistory.records(for: projectStore.selectedProjectID)
            .sorted { $0.createdAt < $1.createdAt }
        if updatedRecords != visibleHistoryRecords {
            visibleHistoryRecords = updatedRecords
            visibleHistoryRevision &+= 1
        }
        normalizeSelectedHistoryPage()
    }

    private func revealCompletedGenerationIfAvailable() {
        guard let receipt = CompletedGenerationStore.load(),
              let record = generationHistory.records.first(where: { $0.taskID == receipt.taskID })
        else { return }

        if let recordProjectID = record.projectID,
           projectStore.selectedProjectID != recordProjectID,
           projectStore.projects.contains(where: { $0.id == recordProjectID }) {
            projectStore.selectedProjectID = recordProjectID
            return
        }

        refreshVisibleHistoryRecords()
        guard visibleHistoryRecords.contains(where: { $0.id == record.id }) else { return }
        outputURL = record.playbackURL
        withAnimation(.snappy(duration: 0.34)) {
            selectedHistoryRecordID = record.id
        }
        CompletedGenerationStore.clear(taskID: receipt.taskID)
    }

    private var canSubmit: Bool {
        draftLoaded && !isRestoringWorkspace && draftProjectID == projectStore.selectedProjectID && !generationPrompt.isEmpty
            && (authSession.quota?.unlimited == true || (authSession.quota?.remaining ?? 0) > 0)
    }

    private var generationPrompt: String {
        return idea.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func optimizePrompt() async {
        guard !optimizingPrompt, !isRestoringWorkspace, draftLoaded else { return }
        let originalIdea = idea
        let trimmedIdea = idea.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedIdea.isEmpty else { return }
        let projectID = draftProjectID
        let imageIDs = referenceImages.map(\.id)
        let duration = durationSeconds
        let token = UUID()
        optimizationToken = token
        let configuration = promptOptimizerSettings.configuration
        optimizingPrompt = true
        defer { if optimizationToken == token { optimizingPrompt = false } }
        do {
            let result = try await PromptOptimizerClient(configuration: configuration).optimize(
                idea: trimmedIdea, imageData: referenceImages.map(\.data), audioCount: 0, durationSeconds: duration
            )
            guard !Task.isCancelled, optimizationToken == token,
                  projectStore.selectedProjectID == projectID, draftProjectID == projectID,
                  idea == originalIdea, referenceImages.map(\.id) == imageIDs, durationSeconds == duration else { return }
            let limitedResult = String(result.prefix(3000))
            guard !limitedResult.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw ComfyUIError.invalidResponse("AI 未返回优化结果")
            }
            ideaBeforeOptimization = originalIdea
            optimizedIdea = limitedResult
            idea = limitedResult
            errorMessage = nil
        } catch {
            guard optimizationToken == token, projectStore.selectedProjectID == projectID else { return }
            errorTitle = "AI 优化失败"
            errorMessage = userFacingErrorMessage(for: error, operation: .promptOptimization)
        }
    }

    private func appendReferenceImages(from items: [PhotosPickerItem]) async {
        defer { referencePickerItems = [] }
        let targetProjectID = projectStore.selectedProjectID
        for item in items.prefix(max(0, 9 - referenceImages.count)) {
            do {
                guard let data = try await item.loadTransferable(type: Data.self),
                      let processed = await Task.detached(priority: .userInitiated, operation: {
                          ReferenceImageProcessor.process(data: data)
                      }).value,
                      let thumbnail = UIImage(data: processed.thumbnailData)
                else { throw ComfyUIError.invalidResponse("无法读取所选图片") }
                guard projectStore.selectedProjectID == targetProjectID else { return }
                referenceImages.append(
                    SelectedReferenceImage(data: processed.jpegData, image: Image(uiImage: thumbnail))
                )
                errorMessage = nil
            } catch {
                NSLog("读取参考图失败：%@", String(describing: error))
                errorTitle = "无法添加参考图"
                errorMessage = userFacingErrorMessage(for: error, operation: .referenceImage)
            }
        }
    }

    private func appendReferenceImage(_ image: UIImage) {
        guard referenceImages.count < 9 else { return }
        let targetProjectID = projectStore.selectedProjectID
        let imageBox = SendableImageBox(image)
        Task {
            guard let processed = await Task.detached(priority: .userInitiated, operation: {
                ReferenceImageProcessor.process(image: imageBox.image)
            }).value,
                  let thumbnail = UIImage(data: processed.thumbnailData),
                  projectStore.selectedProjectID == targetProjectID,
                  referenceImages.count < 9
            else { return }
            referenceImages.append(
                SelectedReferenceImage(data: processed.jpegData, image: Image(uiImage: thumbnail))
            )
            errorMessage = nil
        }
    }


    private func restoreWorkspaceDraft() async {
        saveWorkspaceDraftImmediately()
        let projectID = projectStore.selectedProjectID
        let restoreToken = UUID()
        workspaceRestoreToken = restoreToken
        isRestoringWorkspace = true
        defer {
            if workspaceRestoreToken == restoreToken {
                isRestoringWorkspace = false
            }
        }

        let loadResult = await workspaceDrafts.load(projectID: projectID)
        guard !Task.isCancelled,
              workspaceRestoreToken == restoreToken,
              projectStore.selectedProjectID == projectID
        else { return }

        draftProjectID = projectID
        draftLoaded = loadResult.permitsSaving
        draftRecoveryMessage = nil
        let draft: RestoredCreationWorkspace?
        switch loadResult {
        case .missing: draft = nil
        case let .ready(value): draft = value
        case let .partial(value, issues):
            draft = value
            draftRecoveryMessage = "草稿仅部分恢复，已停止自动保存。" + issues.joined(separator: "；")
        case let .failed(message):
            draftRecoveryMessage = message
            idea = ""; ideaBeforeOptimization = nil; optimizedIdea = nil; referenceImages = []
            return
        }
        guard let draft else {
            idea = ""
            ideaBeforeOptimization = nil
            optimizedIdea = nil
            referenceImages = []
            durationSeconds = 5
            aspectRatio = "9:16 (Portrait Widescreen)"
            megapixels = 0.3
            referenceMode = "match"
            useLightningLoRA = false
            return
        }

        if draft.promptWorkflowVersion >= 2 {
            idea = draft.idea
            ideaBeforeOptimization = draft.optimizedPrompt.isEmpty ? nil : draft.optimizedPrompt
            optimizedIdea = ideaBeforeOptimization == nil ? nil : draft.idea
        } else if !draft.optimizedPrompt.isEmpty {
            idea = draft.optimizedPrompt
            ideaBeforeOptimization = draft.idea
            optimizedIdea = draft.optimizedPrompt
        } else {
            idea = draft.idea
            ideaBeforeOptimization = nil
            optimizedIdea = nil
        }
        referenceImages = draft.images.compactMap { restored in
            guard let thumbnail = UIImage(data: restored.thumbnailData) else { return nil }
            return SelectedReferenceImage(id: restored.id, data: restored.data, image: Image(uiImage: thumbnail))
        }
        durationSeconds = draft.durationSeconds
        aspectRatio = draft.aspectRatio
        megapixels = draft.megapixels
        referenceMode = draft.referenceMode
        useLightningLoRA = draft.useLightningLoRA
    }

    private func scheduleWorkspaceDraftSave() {
        guard !isRestoringWorkspace else { return }
        workspaceSaveTask?.cancel()
        workspaceSaveTask = Task {
            try? await Task.sleep(for: .milliseconds(650))
            guard !Task.isCancelled else { return }
            saveWorkspaceDraft()
        }
    }

    private func saveWorkspaceDraftImmediately() {
        workspaceSaveTask?.cancel()
        workspaceSaveTask = nil
        saveWorkspaceDraft()
    }

    private func saveWorkspaceDraft() {
        guard draftLoaded, !isRestoringWorkspace,
              draftProjectID == nil || projectStore.projects.contains(where: { $0.id == draftProjectID }) else { return }
        workspaceDrafts.save(
            projectID: draftProjectID,
            idea: idea,
            optimizedPrompt: ideaBeforeOptimization ?? "",
            images: referenceImages,
            durationSeconds: durationSeconds,
            aspectRatio: aspectRatio,
            megapixels: megapixels,
            referenceMode: referenceMode,
            useLightningLoRA: useLightningLoRA,
            showingPromptDetails: ideaBeforeOptimization != nil
        )
    }


    private func submit() async {
        guard canSubmit, !generationCoordinator.isBusy else { return }
        let snapshot = GenerationSubmissionSnapshot(
            projectID: draftProjectID, prompt: generationPrompt, imageData: referenceImages.map(\.data),
            durationSeconds: durationSeconds, aspectRatio: aspectRatio, megapixels: megapixels,
            referenceMode: referenceMode, useLightningLoRA: useLightningLoRA,
            seed: Int64.random(in: 0...Int64.max)
        )
        errorMessage = nil
        outputURL = nil
        selectedHistoryRecordID = nil
        await generationCoordinator.submit(snapshot, configuration: comfySettings.configuration)
        await authSession.refreshQuota()
    }

    private func resumePendingGenerationIfNeeded() async {
        generationCoordinator.resume()
    }

    private func controlMenu<Content: View>(title: String, icon: String, @ViewBuilder content: () -> Content) -> some View {
        Menu(content: content) {
            HStack(spacing: 8) {
                Image(systemName: icon).foregroundStyle(FrameMarkTheme.gold)
                Text(title).lineLimit(1)
                Spacer(minLength: 2)
                Image(systemName: "chevron.down").font(.caption2)
            }
            .font(.caption.weight(.medium)).foregroundStyle(FrameMarkTheme.cinematicText)
            .padding(.horizontal, 13)
            .frame(minWidth: 118, minHeight: CreationLayout.controlHeight, maxHeight: CreationLayout.controlHeight)
            .background(FrameMarkTheme.cinematicRaised)
            .clipShape(Capsule())
            .overlay { Capsule().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
            .shadow(color: FrameMarkTheme.goldDeep.opacity(0.07), radius: 8, y: 4)
        }
    }

    private var vipSurfaceGradient: LinearGradient {
        LinearGradient(
            colors: [FrameMarkTheme.crystalHighlight, FrameMarkTheme.porcelain],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    private var vipGoldGradient: LinearGradient {
        LinearGradient(
            colors: [FrameMarkTheme.champagneLight, FrameMarkTheme.gold, FrameMarkTheme.goldDeep],
            startPoint: .leading,
            endPoint: .trailing
        )
    }

    private var generationButtonGradient: LinearGradient {
        if canSubmit || submitting { return vipGoldGradient }
        return LinearGradient(
            colors: [FrameMarkTheme.cinematicRaised, FrameMarkTheme.cinematicMuted.opacity(0.28)],
            startPoint: .leading,
            endPoint: .trailing
        )
    }

    private func userFacingErrorMessage(for error: Error, operation: FailureOperation) -> String {
        if let urlError = error as? URLError {
            switch urlError.code {
            case .notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed:
                return "网络连接失败，请检查网络后重试"
            case .timedOut:
                return "请求超时，请稍后重试"
            default:
                break
            }
        }

        let status: Int?
        if let comfyError = error as? ComfyUIError,
           case let .server(code, _) = comfyError {
            status = code
        } else if let optimizerError = error as? PromptOptimizerError,
                  case let .server(code, _) = optimizerError {
            status = code
        } else {
            status = nil
        }
        if let status {
            switch status {
            case 401, 403:
                return "登录状态已失效，请重新登录后重试"
            case 413:
                return "参考图文件过大，请压缩后重试"
            case 429:
                return "请求过于频繁，请稍后再试"
            case 500...599:
                return "服务暂时繁忙，请稍后重试"
            default:
                break
            }
        }

        switch operation {
        case .promptOptimization:
            return "AI 优化暂时未能完成，请稍后重试"
        case .videoGeneration:
            return "视频生成暂时未能完成，请稍后重试"
        case .referenceImage:
            return "参考图读取失败，请重新选择"
        }
    }

    private func statusCard(icon: String, title: String, detail: String, color: Color) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(color)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(FrameMarkTheme.cinematicText)
                Text(detail).font(.caption).foregroundStyle(FrameMarkTheme.cinematicMuted)
                if let generationProgress, outputURL == nil {
                    ProgressView(value: generationProgress)
                        .tint(color)
                }
            }
            Spacer()
        }
        .cinematicPanel()
    }
}

private struct GenerationButtonShimmer: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var progress: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            let stripeWidth = max(88, proxy.size.width * 0.28)

            LinearGradient(
                colors: [
                    .clear,
                    FrameMarkTheme.champagneLight.opacity(0.2),
                    .white.opacity(0.88),
                    FrameMarkTheme.champagneLight.opacity(0.7),
                    .clear,
                ],
                startPoint: .leading,
                endPoint: .trailing
            )
            .frame(width: stripeWidth, height: proxy.size.height * 1.8)
            .rotationEffect(.degrees(-13))
            .offset(
                x: -stripeWidth + progress * (proxy.size.width + stripeWidth * 1.5),
                y: -proxy.size.height * 0.4
            )
            .blendMode(.screen)
            .opacity(reduceMotion ? 0 : 1)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.linear(duration: 1.65).repeatForever(autoreverses: false)) {
                progress = 1
            }
        }
    }
}

private struct CreationOutputCarousel: View, Equatable {
    let records: [GenerationHistoryRecord]
    let recordsRevision: Int
    let selectedHistoryRecordID: UUID?
    let submitting: Bool
    let stateMessage: String?
    let onSelectionChange: @MainActor (UUID?) -> Void

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.recordsRevision == rhs.recordsRevision
            && lhs.selectedHistoryRecordID == rhs.selectedHistoryRecordID
            && lhs.submitting == rhs.submitting
            && lhs.stateMessage == rhs.stateMessage
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Spacer()
                Text(pageTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(FrameMarkTheme.cinematicMuted)
                Text("\(selectedPageIndex + 1) / \(records.count + 1)")
                    .font(.caption2.monospacedDigit().weight(.bold))
                    .foregroundStyle(FrameMarkTheme.gold)
            }

            ZStack {
                TabView(selection: selectedPageBinding) {
                    ForEach(Array(records.enumerated()), id: \.element.id) { index, record in
                        historyVideoPage(record)
                            .tag(index)
                    }

                    videoPlaceholder
                        .tag(records.count)
                }
                .tabViewStyle(.page(indexDisplayMode: .never))

                HStack {
                    if canMoveToPreviousPage {
                        pageArrow(systemName: "chevron.left", label: "上一条生成记录") {
                            moveToPage(selectedPageIndex - 1)
                        }
                    }
                    Spacer()
                    if canMoveToNextPage {
                        pageArrow(systemName: "chevron.right", label: "下一条生成记录或新建空白") {
                            moveToPage(selectedPageIndex + 1)
                        }
                    }
                }
                .padding(.horizontal, 10)
            }
            .frame(maxWidth: .infinity, minHeight: CreationLayout.videoHeight, maxHeight: CreationLayout.videoHeight)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(FrameMarkTheme.cinematicLine.opacity(0.95), lineWidth: 1)
            }
            .shadow(color: FrameMarkTheme.goldDeep.opacity(0.1), radius: 16, y: 8)
        }
    }

    private var selectedPageIndex: Int {
        guard let selectedHistoryRecordID,
              let index = records.firstIndex(where: { $0.id == selectedHistoryRecordID })
        else { return records.count }
        return index
    }

    private var selectedPageBinding: Binding<Int> {
        Binding(
            get: { selectedPageIndex },
            set: { selectPage(at: $0) }
        )
    }

    private var canMoveToPreviousPage: Bool { selectedPageIndex > 0 }
    private var canMoveToNextPage: Bool { selectedPageIndex < records.count }

    private var pageTitle: String {
        guard let selectedHistoryRecordID,
              let record = records.first(where: { $0.id == selectedHistoryRecordID })
        else { return "新建空白" }
        return record.createdAt.formatted(date: .numeric, time: .shortened)
    }

    private func historyVideoPage(_ record: GenerationHistoryRecord) -> some View {
        let playbackURL = record.playbackURL
        return ZStack(alignment: .topTrailing) {
            StableVideoPlayer(
                url: playbackURL,
                isActive: selectedHistoryRecordID == record.id
            )

            ShareLink(item: playbackURL) {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(FrameMarkTheme.goldDeep)
                    .frame(width: 40, height: 40)
                    .background(FrameMarkTheme.crystalHighlight.opacity(0.94))
                    .clipShape(Circle())
                    .overlay { Circle().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
                    .shadow(color: FrameMarkTheme.goldDeep.opacity(0.16), radius: 8, y: 4)
            }
            .padding(10)
        }
    }

    private var videoPlaceholder: some View {
        ZStack {
            Image("VideoSilkPlaceholder")
                .resizable()
                .scaledToFill()

            VStack(spacing: 12) {
                if submitting {
                    ProgressView()
                        .controlSize(.large)
                        .tint(FrameMarkTheme.gold)
                } else {
                    Image(systemName: "film.stack")
                        .font(.system(size: 34, weight: .medium))
                        .foregroundStyle(FrameMarkTheme.goldDeep.opacity(0.82))
                }
                Text(submitting ? (stateMessage ?? "正在生成视频") : "生成的视频会显示在这里")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(FrameMarkTheme.cinematicText.opacity(0.76))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 48)
            }
        }
    }

    private func selectPage(at index: Int) {
        guard (0...records.count).contains(index) else { return }
        onSelectionChange(index == records.count ? nil : records[index].id)
    }

    private func moveToPage(_ index: Int) {
        withAnimation(.snappy(duration: 0.34)) {
            selectPage(at: index)
        }
    }

    private func pageArrow(systemName: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 16, weight: .bold))
                .foregroundStyle(FrameMarkTheme.primaryButtonText)
                .frame(width: 42, height: 42)
                .background(
                    LinearGradient(
                        colors: [FrameMarkTheme.champagneLight, FrameMarkTheme.gold, FrameMarkTheme.goldDeep],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .clipShape(Circle())
                .overlay { Circle().stroke(FrameMarkTheme.champagneLight.opacity(0.72), lineWidth: 1) }
                .shadow(color: FrameMarkTheme.goldDeep.opacity(0.24), radius: 9, y: 5)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

private final class SendableImageBox: @unchecked Sendable {
    let image: UIImage

    init(_ image: UIImage) {
        self.image = image
    }
}
