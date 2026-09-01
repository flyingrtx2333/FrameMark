import AVKit
import PhotosUI
import SwiftUI
import UIKit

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
    @State private var submitting = false

    @State private var taskID: String?
    @State private var stateMessage: String?
    @State private var generationProgress: Double?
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
                selectedHistoryRecordID = nil
                outputURL = nil
                refreshVisibleHistoryRecords()
                revealCompletedGenerationIfAvailable()
            }
            .onReceive(generationHistory.$records) { _ in
                refreshVisibleHistoryRecords()
            }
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
            if comfySettings.configuration == nil {
                unconfiguredCard
            } else {
                workflowPanel
                if let errorMessage { statusCard(icon: "exclamationmark.triangle.fill", title: errorTitle, detail: errorMessage, color: .red) }
            }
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
        Button("从历史记录中选择", systemImage: "clock.arrow.circlepath") {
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

    private var unconfiguredCard: some View {
        VStack(alignment: .leading, spacing: 18) {
            Image(systemName: "link.badge.plus")
                .font(.system(size: 28, weight: .medium))
                .foregroundStyle(FrameMarkTheme.gold)
            Text("先连接你的 ComfyUI")
                .font(.system(size: 28, weight: .bold, design: .serif))
                .foregroundStyle(FrameMarkTheme.cinematicText)
            Text("帧章会连接你填写的视频生成服务。点右上角齿轮，填写 IP 和端口后即可开始。")
                .font(.subheadline)
                .lineSpacing(4)
                .foregroundStyle(FrameMarkTheme.cinematicMuted)
        }
        .frame(maxWidth: .infinity, minHeight: 240, alignment: .bottomLeading)
        .padding(24)
        .background(vipSurfaceGradient)
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 28, style: .continuous).stroke(FrameMarkTheme.cinematicLine.opacity(0.9), lineWidth: 1) }
        .shadow(color: FrameMarkTheme.goldDeep.opacity(0.09), radius: 18, y: 9)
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
                            .frame(minHeight: 45)
                            .background(useLightningLoRA ? AnyShapeStyle(vipGoldGradient) : AnyShapeStyle(vipSurfaceGradient))
                            .clipShape(Capsule())
                            .overlay { Capsule().stroke(FrameMarkTheme.cinematicLine, lineWidth: useLightningLoRA ? 0 : 1) }
                            .shadow(color: FrameMarkTheme.goldDeep.opacity(0.07), radius: 8, y: 4)
                    }
                    .buttonStyle(.plain)
                }
            }
            .scrollIndicators(.hidden)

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
                    .frame(height: 156).scrollContentBackground(.hidden)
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
        VStack(alignment: .leading, spacing: 8) {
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
                .foregroundStyle(canSubmit || submitting ? FrameMarkTheme.primaryButtonText : FrameMarkTheme.goldDeep.opacity(0.62))
                .padding(.horizontal, 18)
                .frame(maxWidth: .infinity, minHeight: 56)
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
            .frame(maxWidth: .infinity, minHeight: 56)
            .buttonStyle(.plain)
            .disabled(!canSubmit || submitting)

            Text(comfySettings.usesCustomServer ? "自定义服务不计入免费额度" : authSession.quotaLabel)
                .font(.caption)
                .foregroundStyle(FrameMarkTheme.cinematicMuted)
                .padding(.horizontal, 4)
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
              let record = visibleHistoryRecords.first(where: { $0.taskID == receipt.taskID })
        else { return }

        outputURL = record.playbackURL
        withAnimation(.snappy(duration: 0.34)) {
            selectedHistoryRecordID = record.id
        }
        CompletedGenerationStore.clear(taskID: receipt.taskID)
    }

    private var canSubmit: Bool {
        comfySettings.configuration != nil
            && !generationPrompt.isEmpty
            && (comfySettings.usesCustomServer || authSession.quota?.unlimited == true || (authSession.quota?.remaining ?? 0) > 0)
    }

    private var generationPrompt: String {
        return idea.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func optimizePrompt() async {
        let originalIdea = idea
        let trimmedIdea = idea.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedIdea.isEmpty else { return }
        guard let configuration = promptOptimizerSettings.configuration else {
            errorTitle = "AI 优化不可用"
            errorMessage = "请先在设置中填写 AI 优化服务地址"
            return
        }
        optimizingPrompt = true
        defer { optimizingPrompt = false }
        do {
            let optimizedIdea = try await PromptOptimizerClient(configuration: configuration).optimize(
                idea: trimmedIdea,
                imageData: referenceImages.map(\.data),
                audioCount: 0,
                durationSeconds: durationSeconds
            )
            guard !optimizedIdea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw ComfyUIError.invalidResponse("AI 未返回优化结果")
            }
            ideaBeforeOptimization = originalIdea
            self.optimizedIdea = optimizedIdea
            idea = optimizedIdea
            errorMessage = nil
        } catch {
            NSLog("AI 提示词优化失败：%@", String(describing: error))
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
        let projectID = projectStore.selectedProjectID
        let restoreToken = UUID()
        workspaceRestoreToken = restoreToken
        isRestoringWorkspace = true
        defer {
            if workspaceRestoreToken == restoreToken {
                isRestoringWorkspace = false
            }
        }

        let draft = await workspaceDrafts.load(projectID: projectID)
        guard !Task.isCancelled,
              workspaceRestoreToken == restoreToken,
              projectStore.selectedProjectID == projectID
        else { return }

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
        referenceImages = draft.images.compactMap { SelectedReferenceImage(id: $0.id, data: $0.data) }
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
        guard !isRestoringWorkspace else { return }
        workspaceDrafts.save(
            projectID: projectStore.selectedProjectID,
            idea: idea,
            optimizedPrompt: ideaBeforeOptimization ?? "",
            images: referenceImages,
            audios: [],
            durationSeconds: durationSeconds,
            aspectRatio: aspectRatio,
            megapixels: megapixels,
            referenceMode: referenceMode,
            useLightningLoRA: useLightningLoRA,
            showingPromptDetails: ideaBeforeOptimization != nil
        )
    }


    private func submit() async {
        guard let configuration = comfySettings.configuration else { return }
        let prompt = generationPrompt
        guard !prompt.isEmpty else { return }
        submitting = true; errorMessage = nil; outputURL = nil; taskID = nil; generationProgress = nil
        selectedHistoryRecordID = nil
        defer { submitting = false }
        let client = ComfyUIClient(configuration: configuration)
        do {
            var imageReferenceNames: [String] = []
            for (index, reference) in referenceImages.enumerated() {
                stateMessage = "正在上传参考图 \(index + 1) / \(referenceImages.count)"
                imageReferenceNames.append(try await client.uploadReference(
                    data: reference.data,
                    fileName: "framemark-image-\(UUID().uuidString).jpg",
                    contentType: "image/jpeg"
                ))
            }
            let request = ComfyH3Request(
                prompt: prompt,
                durationSeconds: durationSeconds,
                aspectRatio: aspectRatio,
                megapixels: megapixels,
                referenceMode: referenceMode,
                useLightningLoRA: useLightningLoRA,
                seed: Int64.random(in: 0...Int64.max)
            )
            let id = try await client.queueH3Video(request, imageReferences: imageReferenceNames, audioReferences: [])
            if configuration.usesGateway { await authSession.refreshQuota() }
            taskID = id
            let pending = PendingGeneration(
                taskID: id,
                prompt: prompt,
                durationSeconds: durationSeconds,
                aspectRatio: aspectRatio,
                megapixels: megapixels,
                referenceMode: referenceMode,
                useLightningLoRA: useLightningLoRA,
                projectID: projectStore.selectedProjectID,
                createdAt: .now,
                baseURL: configuration.baseURL,
                deviceID: configuration.deviceID,
                usesGateway: configuration.usesGateway
            )
            PendingGenerationStore.save(pending)
            GenerationBackgroundMonitor.schedule()
            await GenerationNotifications.requestAuthorization()
            await GenerationLiveActivityManager.start(for: pending)
            generationProgress = 0.02
            stateMessage = "任务已进入 ComfyUI 队列"
            try await waitForOutput(client: client, pending: pending)
        } catch {
            if let taskID { await GenerationLiveActivityManager.fail(taskID: taskID, message: "生成未能完成") }
            generationProgress = nil
            stateMessage = nil
            NSLog("视频生成失败：%@", String(describing: error))
            errorTitle = "生成失败"
            errorMessage = userFacingErrorMessage(for: error, operation: .videoGeneration)
        }
    }

    private func resumePendingGenerationIfNeeded() async {
        guard !submitting, let pending = PendingGenerationStore.load() else { return }
        submitting = true
        errorMessage = nil
        outputURL = nil
        taskID = pending.taskID
        selectedHistoryRecordID = nil
        await GenerationLiveActivityManager.start(for: pending)
        let elapsed = Date().timeIntervalSince(pending.createdAt)
        generationProgress = estimatedGenerationProgress(elapsed: elapsed, pending: pending)
        stateMessage = "已耗时 \(formattedElapsedTime(elapsed)) · 正在恢复生成进度"
        defer { submitting = false }
        do {
            try await waitForOutput(
                client: ComfyUIClient(configuration: pending.configuration),
                pending: pending
            )
        } catch {
            generationProgress = nil
            stateMessage = nil
            NSLog("恢复视频生成失败：%@", String(describing: error))
            errorTitle = "生成失败"
            errorMessage = userFacingErrorMessage(for: error, operation: .videoGeneration)
        }
    }

    private func waitForOutput(client: ComfyUIClient, pending: PendingGeneration) async throws {
        let startedAt = pending.createdAt
        for _ in 1...180 {
            try await Task.sleep(for: .seconds(3))
            if let file = try await client.outputFile(for: pending.taskID) {
                let elapsed = Date().timeIntervalSince(startedAt)
                generationProgress = 0.96
                stateMessage = "已耗时 \(formattedElapsedTime(elapsed)) · 视频已生成，正在下载"
                await GenerationLiveActivityManager.update(
                    taskID: pending.taskID,
                    progress: 0.96,
                    status: "视频已生成，正在下载",
                    phase: .downloading
                )
                let remoteURL = client.outputURL(for: file)
                let downloadedURL = try await client.downloadOutput(for: file)
                outputURL = try await generationHistory.addGeneration(
                    prompt: pending.prompt,
                    durationSeconds: pending.durationSeconds,
                    aspectRatio: pending.aspectRatio,
                    megapixels: pending.megapixels,
                    referenceMode: pending.referenceMode,
                    useLightningLoRA: pending.useLightningLoRA,
                    taskID: pending.taskID,
                    projectID: pending.projectID,
                    remoteVideoURL: remoteURL,
                    downloadedVideoURL: downloadedURL
                )
                if let generatedRecord = generationHistory.records.first(where: { $0.taskID == pending.taskID }) {
                    withAnimation(.snappy(duration: 0.34)) {
                        selectedHistoryRecordID = generatedRecord.id
                    }
                }
                let shouldNotify = scenePhase != .active
                    && PendingGenerationStore.load()?.taskID == pending.taskID
                if shouldNotify {
                    CompletedGenerationStore.save(taskID: pending.taskID, projectID: pending.projectID)
                }
                PendingGenerationStore.clear(taskID: pending.taskID)
                generationProgress = 1
                stateMessage = "生成完成 · 耗时 \(formattedElapsedTime(Date().timeIntervalSince(startedAt)))，已保存到本机"
                await GenerationLiveActivityManager.complete(taskID: pending.taskID)
                if shouldNotify { await GenerationNotifications.notifyCompleted() }
                return
            }
            let elapsed = Date().timeIntervalSince(startedAt)
            let progress = estimatedGenerationProgress(elapsed: elapsed, pending: pending)
            generationProgress = progress
            stateMessage = "已耗时 \(formattedElapsedTime(elapsed)) · 预计进度 \(Int((progress * 100).rounded()))%"
            await GenerationLiveActivityManager.update(
                taskID: pending.taskID,
                progress: progress,
                status: "正在生成视频"
            )
        }
        throw ComfyUIError.invalidResponse("任务仍在处理中，请稍后重新查看")
    }

    private func estimatedGenerationProgress(elapsed: TimeInterval, pending: PendingGeneration) -> Double {
        let secondsPerVideoSecond = pending.useLightningLoRA ? 14.0 : 35.0
        let resolutionMultiplier = pending.megapixels > 0.3 ? 1.7 : 1.0
        let minimumEstimate = pending.useLightningLoRA ? 90.0 : 180.0
        let estimatedDuration = max(
            minimumEstimate,
            Double(pending.durationSeconds) * secondsPerVideoSecond * resolutionMultiplier
        )
        return min(0.95, max(0.03, elapsed / estimatedDuration * 0.9))
    }

    private func formattedElapsedTime(_ interval: TimeInterval) -> String {
        let totalSeconds = max(0, Int(interval.rounded(.down)))
        return String(format: "%02d:%02d", totalSeconds / 60, totalSeconds % 60)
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
            .padding(.horizontal, 13).frame(minWidth: 118, minHeight: 45)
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
            colors: [FrameMarkTheme.champagneLight, FrameMarkTheme.gold.opacity(0.8), FrameMarkTheme.champagneLight.opacity(0.92)],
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
            .frame(maxWidth: .infinity, minHeight: 290, maxHeight: 290)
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

private struct StableVideoPlayer: UIViewControllerRepresentable {
    let url: URL
    let isActive: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(url: url)
    }

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = context.coordinator.player
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        if context.coordinator.url != url {
            context.coordinator.url = url
            context.coordinator.player.replaceCurrentItem(with: AVPlayerItem(url: url))
            controller.player = context.coordinator.player
        }
        if !isActive {
            context.coordinator.player.pause()
        }
    }

    static func dismantleUIViewController(_ controller: AVPlayerViewController, coordinator: Coordinator) {
        coordinator.player.pause()
        coordinator.player.replaceCurrentItem(with: nil)
        controller.player = nil
    }

    final class Coordinator {
        var url: URL
        let player: AVPlayer

        init(url: URL) {
            self.url = url
            player = AVPlayer(url: url)
        }
    }
}

private final class SendableImageBox: @unchecked Sendable {
    let image: UIImage

    init(_ image: UIImage) {
        self.image = image
    }
}
