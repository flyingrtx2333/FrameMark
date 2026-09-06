import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct ChapterEditorView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var model: ChapterEditorModel
    @State private var step = 0
    @State private var photoSelection: [PhotosPickerItem] = []
    @State private var importingVoice = false
    @State private var showingStoryboard = false
    @State private var removingPhoto: UUID?
    private let steps = ["写给谁", "说故事", "选照片", "预览送出"]

    init(draft: LifeChapter) { _model = StateObject(wrappedValue: ChapterEditorModel(draft: draft)) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    HStack(spacing: 6) {
                        ForEach(steps.indices, id: \.self) { index in
                            Button { step = index } label: {
                                VStack(spacing: 8) {
                                    Capsule().fill(index <= step ? FrameMarkTheme.gold : FrameMarkTheme.line).frame(height: 3)
                                    Text(steps[index]).font(.caption).foregroundStyle(index == step ? FrameMarkTheme.ink : FrameMarkTheme.muted)
                                }
                            }.buttonStyle(.plain).disabled(model.busy)
                        }
                    }
                    Group {
                        switch step {
                        case 0: dedication
                        case 1: story
                        case 2: photographs
                        default: finish
                        }
                    }
                    .disabled(model.busy)
                    if model.importing { ProgressView("正在保存素材到本机") }
                    if model.exporting {
                        VStack(alignment: .leading, spacing: 12) {
                            ProgressView(value: model.progress)
                            Text("本地导出 \(Int(model.progress * 100))% · 请保持 App 在前台")
                                .font(.footnote).foregroundStyle(FrameMarkTheme.muted)
                            Button("取消导出，保留章节") { model.cancelExport() }
                        }.padding(16).chapterPanel()
                    }
                    if let error = model.errorMessage {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(error).font(.footnote).foregroundStyle(.red)
                            if model.hasUnsavedChanges { Button("重试保存") { Task { _ = await model.flush() } }.disabled(model.busy) }
                        }
                    }
                    if step < 3 {
                        Button { withAnimation { step += 1 } } label: {
                            Text("下一步 · " + steps[step + 1]).frame(maxWidth: .infinity).padding(.vertical, 15)
                        }.buttonStyle(.borderedProminent).disabled(model.busy)
                    }
                    Text(model.saveMessage).font(.caption).foregroundStyle(FrameMarkTheme.muted)
                        .frame(maxWidth: .infinity)
                }
                .padding(20).frame(maxWidth: 620).frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(FrameMarkTheme.background).foregroundStyle(FrameMarkTheme.ink)
            .navigationTitle(model.draft.occasion.name).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("存好退出") {
                        model.stopVoice()
                        Task { if await model.flush() { dismiss() } }
                    }.disabled(model.busy)
                }
            }
            .interactiveDismissDisabled(model.busy || model.hasUnsavedChanges)
            .task { await model.loadAssets() }
            .onDisappear { model.leftForeground() }
            .onChange(of: scenePhase) { _, phase in if phase == .background { model.leftForeground() } }
            .onChange(of: photoSelection) { _, items in
                guard !items.isEmpty else { return }
                photoSelection = []
                Task { await model.importPhotos(items) }
            }
            .fileImporter(isPresented: $importingVoice, allowedContentTypes: [.audio]) { result in
                switch result {
                case let .success(url): Task { await model.importVoice(url) }
                case let .failure(error): model.errorMessage = error.localizedDescription
                }
            }
            .sheet(isPresented: $showingStoryboard) {
                ChapterStoryboardView(draft: model.draft)
            }
            .confirmationDialog("从这一章移除照片？原相册不会删除。", isPresented: Binding(
                get: { removingPhoto != nil }, set: { if !$0 { removingPhoto = nil } })) {
                    Button("移出这一章", role: .destructive) {
                        if let id = removingPhoto { model.update { $0.photos.removeAll { $0.id == id } } }
                        removingPhoto = nil
                    }
            }
        }
        .tint(FrameMarkTheme.goldDeep)
    }

    private var dedication: some View {
        VStack(alignment: .leading, spacing: 18) {
            heading("先想起一个人", detail: "不用想提示词。先写下，你想把这一章送给谁。")
            field("送给谁", placeholder: "名字、昵称，或未来的自己", text: model.text(\.recipient, limit: 24))
            field("章节名字", placeholder: model.draft.occasion.suggestion, text: model.text(\.title, limit: 36))
            field("你的落款（选填）", placeholder: "对方熟悉的称呼", text: model.text(\.author, limit: 24))
            Label("照片与故事只保存在本机，完成后由你决定分享给谁。", systemImage: "lock")
                .font(.footnote).foregroundStyle(FrameMarkTheme.muted)
        }
    }

    private var story: some View {
        VStack(alignment: .leading, spacing: 20) {
            heading("写一件小事就够了", detail: "具体的地点、动作、一句说过的话，比笼统的祝福更像你们。")
            answer("开场 · 选填", question: model.draft.occasion.openingQuestion, key: \.opening)
            answer("回忆 · 必填", question: model.draft.occasion.memoryQuestion, key: \.memory)
            answer("想说的话 · 必填", question: model.draft.occasion.closingQuestion, key: \.closing)
            Text("你的原话会成为片中的文字，不自动编造共同经历。")
                .font(.footnote).foregroundStyle(FrameMarkTheme.muted)
        }
    }

    private var photographs: some View {
        let photoCount = model.draft.photos.count
        return VStack(alignment: .leading, spacing: 18) {
            heading("挑那些有故事的照片", detail: "选 3–12 张，按你想讲述的顺序排列。照片保持原样，不生成替代画面。")
            if model.draft.photos.count < 12 {
                PhotosPicker(selection: $photoSelection, maxSelectionCount: 12 - model.draft.photos.count,
                             selectionBehavior: .ordered, matching: .images) {
                    Label("选择照片（\(photoCount)/12）", systemImage: "photo.badge.plus")
                        .frame(maxWidth: .infinity).padding(.vertical, 12)
                }.buttonStyle(.bordered).accessibilityIdentifier("chapter.photos")
            }
            ForEach(Array(model.draft.photos.enumerated()), id: \.element.id) { index, photo in
                VStack(alignment: .leading, spacing: 10) {
                    HStack(alignment: .top, spacing: 12) {
                        Group {
                            if let image = model.thumbnails[photo.id] { Image(uiImage: image).resizable().scaledToFit() }
                            else { Image(systemName: "photo").foregroundStyle(FrameMarkTheme.muted) }
                        }.frame(width: 78, height: 96).background(FrameMarkTheme.background).clipShape(RoundedRectangle(cornerRadius: 8))
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Text("第 \(index + 1) 张").font(.caption).foregroundStyle(FrameMarkTheme.muted)
                                Spacer()
                                Button { movePhoto(index, offset: -1) } label: { Image(systemName: "arrow.up").frame(width: 32, height: 32) }
                                    .disabled(index == 0).accessibilityLabel("照片上移")
                                Button { movePhoto(index, offset: 1) } label: { Image(systemName: "arrow.down").frame(width: 32, height: 32) }
                                    .disabled(index == model.draft.photos.count - 1).accessibilityLabel("照片下移")
                                Button { removingPhoto = photo.id } label: { Image(systemName: "minus.circle").frame(width: 32, height: 32) }
                                    .accessibilityLabel("从章节移除照片")
                            }
                            TextField("这张照片背后发生了什么？（选填）", text: Binding(
                                get: { model.draft.photos.first { $0.id == photo.id }?.caption ?? "" },
                                set: { value in model.update { draft in
                                    if let i = draft.photos.firstIndex(where: { $0.id == photo.id }) { draft.photos[i].caption = String(value.prefix(60)) }
                                } }), axis: .vertical)
                                .font(.subheadline).lineLimit(2...4)
                        }
                    }
                }.padding(12).chapterPanel()
            }
        }
    }

    private var finish: some View {
        VStack(alignment: .leading, spacing: 18) {
            heading("让它成为一份礼物", detail: "先看故事顺序，再把原话和照片放进同一支短片。")
            Picker("画面风格", selection: Binding(get: { model.draft.paper }, set: { value in model.update { $0.paper = value } })) {
                ForEach(ChapterPaper.allCases) { Text($0.name).tag($0) }
            }.pickerStyle(.segmented)
            Picker("期望时长", selection: Binding(get: { model.draft.targetSeconds }, set: { value in model.update { $0.targetSeconds = value } })) {
                ForEach([45, 60, 90], id: \.self) { Text("\($0) 秒").tag($0) }
            }.pickerStyle(.segmented)
            voiceSection
            if let timeline = model.timeline {
                Text("\(timeline.scenes.count) 个片段 · 约 \(Int(ceil(timeline.duration))) 秒 · 720p 竖屏")
                    .font(.footnote).foregroundStyle(FrameMarkTheme.muted)
                if timeline.duration > Double(model.draft.targetSeconds) + 1 {
                    Text("为完整保留文字和录音，时长已适当延长。").font(.caption).foregroundStyle(FrameMarkTheme.muted)
                }
                Button { showingStoryboard = true } label: {
                    Label("先看故事预览", systemImage: "rectangle.stack").frame(maxWidth: .infinity).padding(.vertical, 10)
                }.buttonStyle(.bordered)
                if let url = model.exportedURL {
                    StableVideoPlayer(url: url, isActive: scenePhase == .active)
                        .aspectRatio(9.0 / 16.0, contentMode: .fit).frame(maxHeight: 440).clipShape(RoundedRectangle(cornerRadius: 14))
                    ShareLink(item: url) { Label("分享这份礼物", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity).padding(.vertical, 12) }
                        .buttonStyle(.borderedProminent).accessibilityIdentifier("chapter.share")
                    Text("分享的是视频文件，对方不需要安装帧章。请确认画面中的人同意被分享。")
                        .font(.footnote).foregroundStyle(FrameMarkTheme.muted)
                } else {
                    Button { model.startExport() } label: {
                        Label("制作这份视频礼物", systemImage: "film").frame(maxWidth: .infinity).padding(.vertical, 12)
                    }.buttonStyle(.borderedProminent).accessibilityIdentifier("chapter.export")
                }
            } else {
                Text("还差：" + model.draft.missingRequirements.joined(separator: "、"))
                    .font(.subheadline).foregroundStyle(FrameMarkTheme.goldDeep).padding(16).chapterPanel()
            }
            Text("试用版免费本地成片；不消耗 AI 生成额度。")
                .font(.caption).foregroundStyle(FrameMarkTheme.muted)
        }
    }

    private var voiceSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("让对方听见你的声音", systemImage: "waveform").font(.headline)
            Text("可从语音备忘录导出录音到“文件”，再导入这里。录音从片头播放，不克隆声音。")
                .font(.footnote).foregroundStyle(FrameMarkTheme.muted)
            if let voice = model.draft.voice {
                HStack {
                    Text("已加入 \(Int(ceil(voice.duration))) 秒录音").font(.subheadline)
                    Spacer()
                    Button(model.playingVoice ? "停止" : "试听") { Task { await model.playVoice() } }
                    Button("移除") { model.stopVoice(); model.update { $0.voice = nil } }
                }
            } else {
                Text("不加录音也可以：将导出无声的照片故事。").font(.caption).foregroundStyle(FrameMarkTheme.muted)
            }
            Button { importingVoice = true } label: { Label("导入自己的录音", systemImage: "waveform.badge.plus") }
        }.padding(16).chapterPanel()
    }

    private func heading(_ title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.system(size: 26, weight: .medium, design: .serif))
            Text(detail).font(.subheadline).foregroundStyle(FrameMarkTheme.muted).lineSpacing(4)
        }
    }
    private func field(_ title: String, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline.weight(.medium))
            TextField(placeholder, text: text).padding(14).chapterPanel()
        }
    }
    private func answer(_ label: String, question: String, key: WritableKeyPath<LifeChapter, String>) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack { Text(label).font(.caption).foregroundStyle(FrameMarkTheme.goldDeep); Spacer(); Text("\(model.draft[keyPath: key].count)/120").font(.caption2).foregroundStyle(FrameMarkTheme.muted) }
            Text(question).font(.headline)
            TextField("用你自己的话，写在这里", text: model.text(key, limit: 120), axis: .vertical)
                .lineLimit(3...6).padding(14).chapterPanel()
        }
    }
    private func movePhoto(_ index: Int, offset: Int) {
        model.update { draft in
            let next = index + offset
            guard draft.photos.indices.contains(index), draft.photos.indices.contains(next) else { return }
            draft.photos.swapAt(index, next)
        }
    }
}

private struct ChapterStoryboardView: View {
    let draft: LifeChapter
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                if let timeline = try? ChapterPlanner.make(draft) {
                    LazyVStack(spacing: 20) {
                        Text("这是片中实际使用的画面排版；返回可改原话和照片顺序。")
                            .font(.footnote).foregroundStyle(FrameMarkTheme.muted)
                        ForEach(timeline.scenes) { scene in
                            VStack(spacing: 8) {
                                ChapterScenePreview(scene: scene, draft: draft)
                                Text("\(scene.id + 1) / \(timeline.scenes.count) · 约 \(Int(ceil(scene.duration))) 秒")
                                    .font(.caption).foregroundStyle(FrameMarkTheme.muted)
                            }
                        }
                    }.padding(20).frame(maxWidth: 390).frame(maxWidth: .infinity)
                }
            }.background(FrameMarkTheme.background)
                .navigationTitle("故事预览").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("回去编辑") { dismiss() } } }
        }
    }
}

private struct ChapterScenePreview: View {
    let scene: ChapterScene
    let draft: LifeChapter
    @State private var image: CGImage?
    @State private var error: String?
    var body: some View {
        Group {
            if let image { Image(decorative: image, scale: 1).resizable().scaledToFit() }
            else if let error { Text(error).font(.footnote).foregroundStyle(.red).padding() }
            else { ProgressView() }
        }
        .frame(maxWidth: .infinity).aspectRatio(9.0 / 16.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .task {
            do {
                let assets = try await ChapterRepository.shared.assetDirectory(id: draft.id)
                let result = try await ChapterMovieRenderer().poster(scene: scene, draft: draft, assets: assets)
                guard !Task.isCancelled else { return }
                image = result
            } catch { self.error = error.localizedDescription }
        }
        .accessibilityLabel(scene.heading + " " + scene.text)
    }
}
