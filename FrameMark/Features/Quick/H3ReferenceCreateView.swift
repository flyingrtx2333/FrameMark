import AVKit
import PhotosUI
import SwiftUI
import UIKit

struct H3ReferenceCreateView: View {
    private enum FocusedField: Hashable {
        case idea
        case optimizedPrompt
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
    @State private var optimizedPrompt = ""
    @State private var referencePickerItems: [PhotosPickerItem] = []
    @State private var referenceImages: [SelectedReferenceImage] = []
    @State private var showingReferenceSourceOptions = false
    @State private var showingPhotoLibrary = false
    @State private var showingCamera = false
    @State private var showingHistoryFramePicker = false
    @State private var durationSeconds = 5
    @State private var aspectRatio = "9:16 (Portrait Widescreen)"
    @State private var megapixels = 0.3
    @State private var referenceMode = "match"
    @State private var useLightningLoRA = false
    @State private var submitting = false

    @State private var taskID: String?
    @State private var stateMessage: String?
    @State private var generationProgress: Double?
    @State private var errorMessage: String?
    @State private var outputURL: URL?
    @State private var showingPromptDetails = false
    @State private var optimizingPrompt = false
    @State private var isRestoringWorkspace = false
    @State private var workspaceSaveTask: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 16) {
            outputPanel(url: outputURL)
            if comfySettings.configuration == nil {
                unconfiguredCard
            } else {
                workflowPanel
                if let errorMessage { statusCard(icon: "exclamationmark.triangle.fill", title: "生成失败", detail: errorMessage, color: .red) }
                if let stateMessage, outputURL != nil {
                    statusCard(icon: "checkmark.circle.fill", title: "生成完成", detail: stateMessage, color: .green)
                }
            }
        }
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
        .confirmationDialog("添加参考图", isPresented: $showingReferenceSourceOptions, titleVisibility: .visible) {
            Button("相机", systemImage: "camera") {
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    showingCamera = true
                } else {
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
        .onAppear { restoreWorkspaceDraft() }
        .task { await resumePendingGenerationIfNeeded() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                generationHistory.reload()
                Task {
                    await authSession.refreshQuota()
                    await resumePendingGenerationIfNeeded()
                }
            } else if phase == .background {
                saveWorkspaceDraftImmediately()
                if PendingGenerationStore.load() != nil {
                    GenerationBackgroundMonitor.schedule()
                }
            }
        }
        .onChange(of: projectStore.selectedProjectID) { _, _ in restoreWorkspaceDraft() }
        .onChange(of: idea) { _, _ in scheduleWorkspaceDraftSave() }
        .onChange(of: optimizedPrompt) { _, _ in scheduleWorkspaceDraftSave() }
        .onChange(of: referenceImages.map(\.id)) { _, _ in saveWorkspaceDraftImmediately() }

        .onChange(of: durationSeconds) { _, _ in scheduleWorkspaceDraftSave() }
        .onChange(of: aspectRatio) { _, _ in scheduleWorkspaceDraftSave() }
        .onChange(of: megapixels) { _, _ in scheduleWorkspaceDraftSave() }
        .onChange(of: referenceMode) { _, _ in scheduleWorkspaceDraftSave() }
        .onChange(of: useLightningLoRA) { _, _ in scheduleWorkspaceDraftSave() }
        .onChange(of: showingPromptDetails) { _, _ in scheduleWorkspaceDraftSave() }

        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("收起键盘") { focusedField = nil }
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
        .background(FrameMarkTheme.cinematicSurface)
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 28, style: .continuous).stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
    }

    private var workflowPanel: some View {
        VStack(alignment: .leading, spacing: 18) {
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
                            .background(useLightningLoRA ? FrameMarkTheme.gold : FrameMarkTheme.cinematicRaised)
                            .clipShape(Capsule())
                            .overlay { Capsule().stroke(FrameMarkTheme.cinematicLine, lineWidth: useLightningLoRA ? 0 : 1) }
                    }
                    .buttonStyle(.plain)
                }
            }
            .scrollIndicators(.hidden)

            optimizedPromptEditor
            generationButton
        }
        .contentShape(Rectangle())
        .onTapGesture { focusedField = nil }
    }

    private var promptCanvas: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label("创作描述", systemImage: "text.bubble").font(.headline.weight(.semibold)).foregroundStyle(FrameMarkTheme.cinematicText)
                Spacer()
                Text("\(idea.count) / 1000").font(.caption2.monospacedDigit()).foregroundStyle(FrameMarkTheme.cinematicMuted)
            }
            ZStack(alignment: .topLeading) {
                TextEditor(text: $idea)
                    .frame(height: 174).scrollContentBackground(.hidden)
                    .font(.title3)
                    .foregroundStyle(FrameMarkTheme.cinematicText).tint(FrameMarkTheme.gold)
                    .focused($focusedField, equals: .idea)
                if idea.isEmpty {
                    Text("描述你想生成的画面。\n\n角色、动作、镜头、光线、氛围……")
                        .font(.title3).foregroundStyle(FrameMarkTheme.cinematicMuted.opacity(0.78))
                        .lineSpacing(5)
                        .padding(.horizontal, 5).padding(.vertical, 8).allowsHitTesting(false)
                }
            }
            .padding(4)
            .onChange(of: idea) { _, value in
                if value.count > 1000 { idea = String(value.prefix(1000)) }
                if !optimizedPrompt.isEmpty { optimizedPrompt = "" }
            }
            HStack {
                referencePicker
                Spacer()
            }
            referenceTray
        }
        .padding(20)
        .background(FrameMarkTheme.cinematicSurface)
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 26, style: .continuous).stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
        .shadow(color: FrameMarkTheme.ink.opacity(0.06), radius: 18, y: 8)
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
            .background(FrameMarkTheme.cinematicRaised)
            .clipShape(Circle())
            .overlay { Circle().stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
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
                                .frame(width: 64, height: 64)
                                .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
                            removeButton { referenceImages.removeAll { $0.id == reference.id } }
                        }
                    }

                }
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

    private var optimizedPromptEditor: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                focusedField = nil
                if optimizedPrompt.isEmpty {
                    Task { await optimizePrompt() }
                } else {
                    showingPromptDetails.toggle()
                }
            } label: {
                HStack(spacing: 11) {
                    Image(systemName: "sparkles").foregroundStyle(FrameMarkTheme.gold)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(optimizingPrompt ? "AI 正在优化提示词" : (optimizedPrompt.isEmpty ? "AI 优化提示词（可选）" : "实际提示词已就绪"))
                            .font(.subheadline.weight(.bold)).foregroundStyle(FrameMarkTheme.cinematicText)
                        if optimizingPrompt {
                            Text("正在调用 AI 优化服务")
                                .font(.caption2).foregroundStyle(FrameMarkTheme.cinematicMuted)
                        }
                    }
                    Spacer()
                    Image(systemName: optimizedPrompt.isEmpty || !showingPromptDetails ? "chevron.down" : "chevron.up")
                        .font(.caption.weight(.bold)).foregroundStyle(FrameMarkTheme.cinematicMuted)
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
                .background(FrameMarkTheme.cinematicSurface)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 18).stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
            }
            .buttonStyle(.plain)
            .disabled(idea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || optimizingPrompt)

            if !optimizedPrompt.isEmpty && showingPromptDetails {
                VStack(alignment: .leading, spacing: 8) {
                    TextEditor(text: $optimizedPrompt)
                        .frame(height: 132)
                        .scrollContentBackground(.hidden)
                        .font(.caption.monospaced())
                        .foregroundStyle(FrameMarkTheme.cinematicText)
                        .tint(FrameMarkTheme.gold)
                        .focused($focusedField, equals: .optimizedPrompt)
                        .padding(8)
                        .background(FrameMarkTheme.cinematicRaised)
                        .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
                        .overlay { RoundedRectangle(cornerRadius: 13).stroke(FrameMarkTheme.cinematicLine, lineWidth: 1) }
                    HStack {
                        Button("重新优化") {
                            focusedField = nil
                            Task { await optimizePrompt() }
                        }
                        Spacer()
                        Button {
                            UIPasteboard.general.string = optimizedPrompt
                        } label: {
                            Label("复制", systemImage: "doc.on.doc")
                        }
                    }
                    .font(.caption.weight(.bold)).foregroundStyle(FrameMarkTheme.gold)
                }
            }
        }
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
                HStack(spacing: 8) {
                    if submitting { ProgressView().tint(FrameMarkTheme.primaryButtonText) }
                    Image(systemName: "sparkles")
                    Text(generationButtonTitle)
                        .fontWeight(.bold)
                    Spacer()
                    if !submitting {
                        Image(systemName: "arrow.right.circle.fill")
                    }
                }
                .foregroundStyle(canSubmit || submitting ? FrameMarkTheme.primaryButtonText : FrameMarkTheme.cinematicMuted)
                .padding(.horizontal, 18)
                .frame(maxWidth: .infinity, minHeight: 56)
                .contentShape(Rectangle())
                .background(canSubmit || submitting ? FrameMarkTheme.gold : FrameMarkTheme.cinematicRaised)
                .clipShape(RoundedRectangle(cornerRadius: 19, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 19)
                        .stroke(canSubmit || submitting ? .clear : FrameMarkTheme.cinematicLine, lineWidth: 1)
                }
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

    private func outputPanel(url: URL?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("生成结果").font(.system(size: 20, weight: .bold, design: .serif)).foregroundStyle(FrameMarkTheme.cinematicText)
            if let url {
                ZStack(alignment: .topTrailing) {
                    VideoPlayer(player: AVPlayer(url: url))

                    ShareLink(item: url) {
                        Label("分享", systemImage: "square.and.arrow.up")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 11)
                            .frame(minHeight: 36)
                            .background(.black.opacity(0.58))
                            .clipShape(Capsule())
                    }
                    .padding(10)
                }
                .frame(height: 260)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            } else {
                ZStack {
                    LinearGradient(
                        colors: [FrameMarkTheme.cinematicRaised, FrameMarkTheme.cinematicSurface],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )

                    VStack(spacing: 12) {
                        if submitting {
                            ProgressView()
                                .controlSize(.large)
                                .tint(FrameMarkTheme.gold)
                        } else {
                            Image(systemName: "film.stack")
                                .font(.system(size: 34, weight: .medium))
                                .foregroundStyle(FrameMarkTheme.gold.opacity(0.78))
                        }
                        Text(submitting ? (stateMessage ?? "正在生成视频") : "生成的视频会显示在这里")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(FrameMarkTheme.cinematicMuted)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 24)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 260, maxHeight: 260)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(FrameMarkTheme.cinematicLine, style: StrokeStyle(lineWidth: 1, dash: [7, 6]))
                }
            }
        }
    }

    private var canSubmit: Bool {
        comfySettings.configuration != nil
            && !generationPrompt.isEmpty
            && (comfySettings.usesCustomServer || authSession.quota?.unlimited == true || (authSession.quota?.remaining ?? 0) > 0)
    }

    private var generationPrompt: String {
        let optimized = optimizedPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        if !optimized.isEmpty { return optimized }
        return idea.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func optimizePrompt() async {
        let trimmedIdea = idea.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedIdea.isEmpty else { return }
        guard let configuration = promptOptimizerSettings.configuration else {
            errorMessage = "请先在设置中填写 AI 优化服务地址"
            return
        }
        optimizingPrompt = true
        defer { optimizingPrompt = false }
        do {
            optimizedPrompt = try await PromptOptimizerClient(configuration: configuration).optimize(
                idea: trimmedIdea,
                imageData: referenceImages.map(\.data),
                audioCount: 0
            )
            showingPromptDetails = true
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func appendReferenceImages(from items: [PhotosPickerItem]) async {
        defer { referencePickerItems = [] }
        for item in items.prefix(max(0, 9 - referenceImages.count)) {
            do {
                guard let data = try await item.loadTransferable(type: Data.self),
                      let uiImage = UIImage(data: data),
                      let jpegData = uiImage.jpegData(compressionQuality: 0.94)
                else { throw ComfyUIError.invalidResponse("无法读取所选图片") }
                referenceImages.append(SelectedReferenceImage(data: jpegData, image: Image(uiImage: uiImage)))
                errorMessage = nil
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func appendReferenceImage(_ image: UIImage) {
        guard referenceImages.count < 9,
              let jpegData = image.jpegData(compressionQuality: 0.94)
        else { return }
        referenceImages.append(SelectedReferenceImage(data: jpegData, image: Image(uiImage: image)))
        errorMessage = nil
    }


    private func restoreWorkspaceDraft() {
        isRestoringWorkspace = true
        defer { isRestoringWorkspace = false }

        guard let draft = workspaceDrafts.load(projectID: projectStore.selectedProjectID) else {
            idea = ""
            optimizedPrompt = ""
            referenceImages = []
            durationSeconds = 5
            aspectRatio = "9:16 (Portrait Widescreen)"
            megapixels = 0.3
            referenceMode = "match"
            useLightningLoRA = false
            showingPromptDetails = false
            return
        }

        idea = draft.idea
        optimizedPrompt = draft.optimizedPrompt
        referenceImages = draft.images.compactMap { SelectedReferenceImage(id: $0.id, data: $0.data) }
        durationSeconds = draft.durationSeconds
        aspectRatio = draft.aspectRatio
        megapixels = draft.megapixels
        referenceMode = draft.referenceMode
        useLightningLoRA = draft.useLightningLoRA
        showingPromptDetails = draft.showingPromptDetails && !draft.optimizedPrompt.isEmpty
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
            optimizedPrompt: optimizedPrompt,
            images: referenceImages,
            audios: [],
            durationSeconds: durationSeconds,
            aspectRatio: aspectRatio,
            megapixels: megapixels,
            referenceMode: referenceMode,
            useLightningLoRA: useLightningLoRA,
            showingPromptDetails: showingPromptDetails
        )
    }


    private func submit() async {
        guard let configuration = comfySettings.configuration else { return }
        let prompt = generationPrompt
        guard !prompt.isEmpty else { return }
        submitting = true; errorMessage = nil; outputURL = nil; taskID = nil; generationProgress = nil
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
            errorMessage = error.localizedDescription
        }
    }

    private func resumePendingGenerationIfNeeded() async {
        guard !submitting, let pending = PendingGenerationStore.load() else { return }
        submitting = true
        errorMessage = nil
        outputURL = nil
        taskID = pending.taskID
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
            errorMessage = error.localizedDescription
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
                outputURL = try generationHistory.addGeneration(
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
                let shouldNotify = PendingGenerationStore.load()?.taskID == pending.taskID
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
