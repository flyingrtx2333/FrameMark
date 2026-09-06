import SwiftUI

/// Product trial: story gifts are the primary entrance; the previous AI workspace remains available.
struct RootView: View {
    @EnvironmentObject private var authSession: FrameMarkAuthSession
    @State private var chapters: [LifeChapter] = []
    @State private var selected: LifeChapter?
    @State private var showingLab = false
    @State private var creating = false
    @State private var error: String?
    @State private var unreadable = 0
    @ObservedObject private var generation = GenerationCoordinator.shared

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    HStack {
                        BrandMark()
                        Spacer()
                        Text("人生章节 · 试用").font(.caption).foregroundStyle(FrameMarkTheme.goldDeep)
                    }
                    hero
                    VStack(alignment: .leading, spacing: 12) {
                        Text("从一个值得留下的时刻开始").font(.headline)
                        ForEach(ChapterOccasion.allCases) { occasion in
                            Button { create(occasion) } label: {
                                HStack(spacing: 14) {
                                    Image(systemName: occasion.symbol)
                                        .font(.system(size: 24, weight: .light))
                                        .frame(width: 48, height: 56)
                                        .foregroundStyle(FrameMarkTheme.goldDeep)
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(occasion.name).font(.headline).foregroundStyle(FrameMarkTheme.ink)
                                        Text(occasion.suggestion).font(.subheadline).foregroundStyle(FrameMarkTheme.muted)
                                    }
                                    Spacer(minLength: 4)
                                    Image(systemName: "arrow.up.right").foregroundStyle(FrameMarkTheme.goldDeep)
                                }
                                .padding(14).chapterPanel()
                            }
                            .buttonStyle(.plain).disabled(creating)
                            .accessibilityIdentifier("chapter.create.\(occasion.rawValue)")
                        }
                    }
                    if creating { ProgressView("正在打开一份新章节") }
                    if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                    if unreadable > 0 {
                        Text("有 \(unreadable) 份章节暂时无法读取，原文件已保留。").font(.footnote).foregroundStyle(.orange)
                    }
                    if !chapters.isEmpty {
                        VStack(alignment: .leading, spacing: 12) {
                            HStack { Text("留在本机的章节").font(.headline); Spacer(); Text("\(chapters.count) 份").font(.caption).foregroundStyle(FrameMarkTheme.muted) }
                            ForEach(chapters) { chapter in
                                Button {
                                    Task {
                                        do { selected = try await ChapterRepository.shared.load(chapter.id) }
                                        catch { self.error = error.localizedDescription }
                                    }
                                } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "book.closed").foregroundStyle(FrameMarkTheme.goldDeep)
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(chapter.displayTitle).foregroundStyle(FrameMarkTheme.ink).lineLimit(2)
                                            Text("\(chapter.recipient.isEmpty ? "还没写收件人" : "送给 " + chapter.recipient) · \(chapter.photos.count) 张照片")
                                                .font(.caption).foregroundStyle(FrameMarkTheme.muted)
                                        }
                                        Spacer(); Image(systemName: "chevron.right").font(.caption).foregroundStyle(FrameMarkTheme.muted)
                                    }
                                    .padding(14).chapterPanel()
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                    VStack(spacing: 12) {
                        Label("本地制作，不上传照片或录音", systemImage: "lock.shield").font(.footnote).foregroundStyle(FrameMarkTheme.muted)
                        Button(generation.isBusy ? "查看原来的生成任务" : "视频实验室 · 原有功能") { showingLab = true }
                            .font(.footnote).foregroundStyle(FrameMarkTheme.goldDeep)
                            .accessibilityIdentifier("chapter.legacy")
                    }.frame(maxWidth: .infinity).padding(.top, 4)
                }
                .padding(20).frame(maxWidth: 620).frame(maxWidth: .infinity)
            }
            .background(FrameMarkTheme.background).foregroundStyle(FrameMarkTheme.ink)
            .toolbar(.hidden, for: .navigationBar)
            .task { await reload() }
            .refreshable { await reload() }
            .sheet(item: $selected, onDismiss: { Task { await reload() } }) { chapter in
                ChapterEditorView(draft: chapter)
            }
            .fullScreenCover(isPresented: $showingLab) {
                VStack(spacing: 0) {
                    HStack {
                        Button("返回人生章节") { showingLab = false }.padding(14)
                        Spacer()
                    }.background(FrameMarkTheme.background)
                    LegacyCreationRootView()
                }.task { await authSession.restore() }
            }
        }
    }

    private var hero: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text("把没说完的话，\n放进一份礼物。")
                .font(.system(size: 32, weight: .medium, design: .serif)).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("chapter.hero")
            Text("几张照片，一件真实的小事，\n一句只想说给对方听的话。")
                .font(.subheadline).lineSpacing(5).foregroundStyle(FrameMarkTheme.muted)
            HStack(spacing: 8) {
                Image(systemName: "photo.on.rectangle.angled")
                Text("照片"); Text("＋"); Image(systemName: "text.quote"); Text("故事"); Text("＋"); Image(systemName: "waveform"); Text("你的声音")
            }.font(.caption).foregroundStyle(FrameMarkTheme.goldDeep)
            Divider().overlay(FrameMarkTheme.line)
            Text("做成一封能播放、能送出的信。").font(.subheadline)
        }
        .padding(24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LinearGradient(colors: [FrameMarkTheme.surface, FrameMarkTheme.gold.opacity(0.1)], startPoint: .topLeading, endPoint: .bottomTrailing))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .overlay { RoundedRectangle(cornerRadius: 24).stroke(FrameMarkTheme.line, lineWidth: 1) }
    }

    private func create(_ occasion: ChapterOccasion) {
        guard !creating else { return }
        creating = true
        Task {
            defer { creating = false }
            do { selected = try await ChapterRepository.shared.create(occasion: occasion) }
            catch { self.error = error.localizedDescription }
        }
    }
    private func reload() async {
        do {
            let result = try await ChapterRepository.shared.list()
            chapters = result.chapters; unreadable = result.unreadableCount; error = nil
        } catch { self.error = error.localizedDescription }
    }
}

extension View {
    func chapterPanel() -> some View {
        background(FrameMarkTheme.surface)
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).stroke(FrameMarkTheme.line.opacity(0.7), lineWidth: 1) }
    }
}
