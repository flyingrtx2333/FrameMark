import AVKit
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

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
    @State private var idea = ""
    @State private var optimizedPrompt = ""
    @State private var referencePickerItems: [PhotosPickerItem] = []
    @State private var referenceImages: [SelectedReferenceImage] = []
    @State private var referenceAudios: [SelectedReferenceAudio] = []
    @State private var showingAudioImporter = false
    @State private var durationSeconds = 5
    @State private var aspectRatio = "9:16 (Portrait Widescreen)"
    @State private var megapixels = 0.3
    @State private var referenceMode = "match"
    @State private var useLightningLoRA = false
    @State private var submitting = false

    @State private var taskID: String?
    @State private var stateMessage: String?
    @State private var errorMessage: String?
    @State private var outputURL: URL?
    @State private var showingPromptDetails = false
    @State private var optimizingPrompt = false
    @State private var isRestoringWorkspace = false

    var body: some View {
        VStack(spacing: 16) {
            if comfySettings.configuration == nil {
                unconfiguredCard
            } else {
                workflowPanel
                if let errorMessage { statusCard(icon: "exclamationmark.triangle.fill", title: "H3 工作流失败", detail: errorMessage, color: .red) }
                if let stateMessage { statusCard(icon: outputURL == nil ? "arrow.triangle.2.circlepath" : "checkmark.circle.fill", title: outputURL == nil ? "H3 工作流" : "生成完成", detail: stateMessage, color: outputURL == nil ? FrameMarkTheme.gold : .green) }
                if let outputURL { outputPanel(url: outputURL) }
            }
        }
        .onChange(of: referencePickerItems) { _, items in
            guard !items.isEmpty else { return }
            Task { await appendReferenceImages(from: items) }
        }
        .onAppear { restoreWorkspaceDraft() }
        .onChange(of: projectStore.selectedProjectID) { _, _ in restoreWorkspaceDraft() }
        .onChange(of: idea) { _, _ in saveWorkspaceDraft() }
        .onChange(of: optimizedPrompt) { _, _ in saveWorkspaceDraft() }
        .onChange(of: referenceImages.map(\.id)) { _, _ in saveWorkspaceDraft() }
        .onChange(of: referenceAudios.map(\.id)) { _, _ in saveWorkspaceDraft() }
        .onChange(of: durationSeconds) { _, _ in saveWorkspaceDraft() }
        .onChange(of: aspectRatio) { _, _ in saveWorkspaceDraft() }
        .onChange(of: megapixels) { _, _ in saveWorkspaceDraft() }
        .onChange(of: referenceMode) { _, _ in saveWorkspaceDraft() }
        .onChange(of: useLightningLoRA) { _, _ in saveWorkspaceDraft() }
        .onChange(of: showingPromptDetails) { _, _ in saveWorkspaceDraft() }
        .fileImporter(isPresented: $showingAudioImporter, allowedContentTypes: [.audio], allowsMultipleSelection: true) { result in
            Task { await importReferenceAudio(result) }
        }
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
            Text("帧章只会向你填写的地址提交 MiniMax H3 工作流。点右上角齿轮，填写 IP 和端口后即可开始。")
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
                referencePicker
                Button { showingAudioImporter = true } label: {
                    Image(systemName: "waveform.badge.plus")
                        .font(.title3.weight(.medium))
                        .foregroundStyle(FrameMarkTheme.gold)
                        .frame(width: 52, height: 52)
                        .background(FrameMarkTheme.cinematicRaised)
                        .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(referenceAudios.count >= 3)
                .accessibilityLabel("添加参考音频")
            }
            ZStack(alignment: .topLeading) {
                TextEditor(text: $idea)
                    .frame(minHeight: 235).scrollContentBackground(.hidden)
                    .font(.title3)
                    .foregroundStyle(FrameMarkTheme.cinematicText).tint(FrameMarkTheme.gold)
                    .focused($focusedField, equals: .idea)
                if idea.isEmpty {
                    Text("描述你想让参考图如何动起来。\n\n角色、动作、镜头、光线、氛围……")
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
        let latestImage = referenceImages.last?.image

        return PhotosPicker(selection: $referencePickerItems, maxSelectionCount: max(1, 9 - selectedCount), matching: .images) {
            Group {
                if let latestImage {
                    latestImage.resizable().scaledToFill()
                } else {
                    Image(systemName: "photo.badge.plus")
                        .font(.title3.weight(.medium))
                        .foregroundStyle(FrameMarkTheme.gold)
                }
            }
            .frame(width: 52, height: 52)
            .background(FrameMarkTheme.cinematicRaised)
            .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
            .overlay(alignment: .topTrailing) {
                Text("\(selectedCount)/9")
                    .font(.system(size: 9, weight: .bold, design: .monospaced))
                    .foregroundStyle(FrameMarkTheme.primaryButtonText)
                    .padding(.horizontal, 5).padding(.vertical, 3)
                    .background(FrameMarkTheme.gold)
                    .clipShape(Capsule())
                    .offset(x: 5, y: -5)
            }
        }
        .buttonStyle(.plain)
        .disabled(selectedCount >= 9)
        .accessibilityLabel("添加参考图，最多 9 张")
    }

    @ViewBuilder
    private var referenceTray: some View {
        if !referenceImages.isEmpty || !referenceAudios.isEmpty {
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
                    ForEach(referenceAudios) { reference in
                        HStack(spacing: 8) {
                            Image(systemName: "waveform").foregroundStyle(FrameMarkTheme.gold)
                            Text(reference.fileName).lineLimit(1)
                            removeButton { referenceAudios.removeAll { $0.id == reference.id } }
                        }
                        .font(.caption.weight(.medium)).foregroundStyle(FrameMarkTheme.cinematicText)
                        .padding(.leading, 11).padding(.trailing, 5)
                        .frame(height: 50)
                        .background(FrameMarkTheme.cinematicRaised)
                        .clipShape(Capsule())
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
                        .frame(minHeight: 170)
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

    private var generationButton: some View {
        Button {
            focusedField = nil
            Task { await submit() }
        } label: {
            HStack(spacing: 8) {
                if submitting { ProgressView().tint(FrameMarkTheme.primaryButtonText) }
                Image(systemName: "sparkles")
                Text(submitting ? "正在提交并等待生成" : "生成视频")
                    .fontWeight(.bold)
                Spacer()
                Image(systemName: "arrow.right.circle.fill")
            }
            .foregroundStyle(canSubmit ? FrameMarkTheme.primaryButtonText : FrameMarkTheme.cinematicMuted)
            .padding(.horizontal, 18)
            .frame(maxWidth: .infinity, minHeight: 56)
            .contentShape(Rectangle())
            .background(canSubmit ? FrameMarkTheme.gold : FrameMarkTheme.cinematicRaised)
            .clipShape(RoundedRectangle(cornerRadius: 19, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 19)
                    .stroke(canSubmit ? .clear : FrameMarkTheme.cinematicLine, lineWidth: 1)
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
        .disabled(!canSubmit || submitting)
    }

    private func outputPanel(url: URL) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("生成结果").font(.system(size: 20, weight: .bold, design: .serif)).foregroundStyle(FrameMarkTheme.cinematicText)
            VideoPlayer(player: AVPlayer(url: url))
                .frame(height: 260)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            ShareLink(item: url) {
                Label("分享或保存视频", systemImage: "square.and.arrow.up")
                    .font(.caption.weight(.bold)).foregroundStyle(FrameMarkTheme.gold)
            }
        }
        .cinematicPanel()
    }

    private var canSubmit: Bool {
        comfySettings.configuration != nil
            && (!referenceImages.isEmpty || !referenceAudios.isEmpty)
            && !generationPrompt.isEmpty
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
                audioCount: referenceAudios.count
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

    private func importReferenceAudio(_ result: Result<[URL], Error>) async {
        do {
            let urls = try result.get()
            for url in urls.prefix(max(0, 3 - referenceAudios.count)) {
                let isAccessible = url.startAccessingSecurityScopedResource()
                defer { if isAccessible { url.stopAccessingSecurityScopedResource() } }
                let data = try Data(contentsOf: url)
                guard !data.isEmpty else { throw ComfyUIError.invalidResponse("参考音频为空") }
                let ext = url.pathExtension.lowercased()
                referenceAudios.append(SelectedReferenceAudio(
                    data: data,
                    fileName: url.deletingPathExtension().lastPathComponent,
                    fileExtension: ext.isEmpty ? "m4a" : ext,
                    contentType: audioContentType(for: ext)
                ))
            }
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func audioContentType(for fileExtension: String) -> String {
        switch fileExtension {
        case "mp3": "audio/mpeg"
        case "wav": "audio/wav"
        case "aac": "audio/aac"
        case "flac": "audio/flac"
        case "ogg": "audio/ogg"
        default: "audio/mp4"
        }
    }

    private func restoreWorkspaceDraft() {
        isRestoringWorkspace = true
        defer { isRestoringWorkspace = false }

        guard let draft = workspaceDrafts.load(projectID: projectStore.selectedProjectID) else {
            idea = ""
            optimizedPrompt = ""
            referenceImages = []
            referenceAudios = []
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
        referenceAudios = draft.audios.map {
            SelectedReferenceAudio(
                id: $0.id,
                data: $0.data,
                fileName: $0.fileName,
                fileExtension: $0.fileExtension,
                contentType: $0.contentType
            )
        }
        durationSeconds = draft.durationSeconds
        aspectRatio = draft.aspectRatio
        megapixels = draft.megapixels
        referenceMode = draft.referenceMode
        useLightningLoRA = draft.useLightningLoRA
        showingPromptDetails = draft.showingPromptDetails && !draft.optimizedPrompt.isEmpty
    }

    private func saveWorkspaceDraft() {
        guard !isRestoringWorkspace else { return }
        workspaceDrafts.save(
            projectID: projectStore.selectedProjectID,
            idea: idea,
            optimizedPrompt: optimizedPrompt,
            images: referenceImages,
            audios: referenceAudios,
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
        submitting = true; errorMessage = nil; outputURL = nil; taskID = nil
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
            var audioReferenceNames: [String] = []
            for (index, reference) in referenceAudios.enumerated() {
                stateMessage = "正在上传参考音频 \(index + 1) / \(referenceAudios.count)"
                audioReferenceNames.append(try await client.uploadReference(
                    data: reference.data,
                    fileName: "framemark-audio-\(UUID().uuidString).\(reference.fileExtension)",
                    contentType: reference.contentType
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
            let id = try await client.queueH3Video(request, imageReferences: imageReferenceNames, audioReferences: audioReferenceNames)
            taskID = id
            stateMessage = "任务已进入 ComfyUI 队列"
            try await waitForOutput(client: client, promptID: id, prompt: prompt)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func waitForOutput(client: ComfyUIClient, promptID: String, prompt: String) async throws {
        for attempt in 1...180 {
            try await Task.sleep(for: .seconds(3))
            if let file = try await client.outputFile(for: promptID) {
                stateMessage = "视频已生成，正在安全下载"
                let remoteURL = client.outputURL(for: file)
                let downloadedURL = try await client.downloadOutput(for: file)
                outputURL = try generationHistory.addGeneration(
                    prompt: prompt,
                    durationSeconds: durationSeconds,
                    aspectRatio: aspectRatio,
                    megapixels: megapixels,
                    referenceMode: referenceMode,
                    useLightningLoRA: useLightningLoRA,
                    taskID: promptID,
                    projectID: projectStore.selectedProjectID,
                    remoteVideoURL: remoteURL,
                    downloadedVideoURL: downloadedURL
                )
                stateMessage = "任务 \(promptID.prefix(8)) 已完成并保存到本机"
                return
            }
            stateMessage = "正在生成视频（第 \(attempt) 次检查）"
        }
        throw ComfyUIError.invalidResponse("任务仍在处理中，请稍后重新查看")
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
            }
            Spacer()
        }
        .cinematicPanel()
    }
}
