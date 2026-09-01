import AVFoundation
import AVKit
import SwiftUI
import UIKit

enum GenerationLibrarySection: String, CaseIterable, Identifiable {
    case records
    case assets

    var id: Self { self }
    var title: String { self == .records ? "生成记录" : "资产库" }
    var systemImage: String { self == .records ? "list.bullet.rectangle" : "square.grid.2x2" }
}

private enum GenerationAspectFilter: String, CaseIterable, Identifiable {
    case all, portrait, landscape
    var id: Self { self }
    var title: String {
        switch self {
        case .all: "全部画幅"
        case .portrait: "竖屏 9:16"
        case .landscape: "横屏 16:9"
        }
    }
}

private enum GenerationDurationFilter: String, CaseIterable, Identifiable {
    case all, short, long
    var id: Self { self }
    var title: String {
        switch self {
        case .all: "全部时长"
        case .short: "5 秒以内"
        case .long: "5 秒以上"
        }
    }
}

struct GenerationLibraryView: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var history: GenerationHistoryStore
    @EnvironmentObject private var projectStore: ProjectStore
    @State private var selectedSection: GenerationLibrarySection
    @State private var searchText = ""
    @State private var favoritesOnly = false
    @State private var aspectFilter: GenerationAspectFilter = .all
    @State private var durationFilter: GenerationDurationFilter = .all

    init(initialSection: GenerationLibrarySection = .records) {
        _selectedSection = State(initialValue: initialSection)
    }

    private var visibleRecords: [GenerationHistoryRecord] {
        history.records(for: projectStore.selectedProjectID).sorted { $0.createdAt > $1.createdAt }
    }

    private var filteredRecords: [GenerationHistoryRecord] {
        visibleRecords.filter { record in
            let matchesSearch = searchText.isEmpty
                || record.prompt.localizedStandardContains(searchText)
                || record.taskID.localizedStandardContains(searchText)
            let matchesFavorite = !favoritesOnly || history.isFavorite(record.id)
            let matchesAspect: Bool = switch aspectFilter {
            case .all: true
            case .portrait: record.aspectRatio.hasPrefix("9:16")
            case .landscape: record.aspectRatio.hasPrefix("16:9")
            }
            let matchesDuration: Bool = switch durationFilter {
            case .all: true
            case .short: record.durationSeconds <= 5
            case .long: record.durationSeconds > 5
            }
            return matchesSearch && matchesFavorite && matchesAspect && matchesDuration
        }
    }

    private var hasActiveFilters: Bool {
        favoritesOnly || aspectFilter != .all || durationFilter != .all
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("资料类型", selection: $selectedSection) {
                    ForEach(GenerationLibrarySection.allCases) { section in
                        Label(section.title, systemImage: section.systemImage).tag(section)
                    }
                }
                .pickerStyle(.segmented)
                .tint(FrameMarkTheme.gold)
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 8)

                Group {
                    if visibleRecords.isEmpty {
                        emptyState("还没有生成记录", icon: "sparkles.rectangle.stack", detail: "成功生成的视频会自动保存在这里。")
                    } else if filteredRecords.isEmpty {
                        emptyState("没有符合条件的内容", icon: "line.3.horizontal.decrease.circle", detail: "换一个关键词，或清除筛选条件后再试。")
                    } else if selectedSection == .records {
                        GenerationRecordList(records: filteredRecords)
                    } else {
                        GenerationAssetMasonryGrid(records: filteredRecords)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(FrameMarkTheme.cinematicBackground)
            .navigationTitle(projectStore.selectedProject?.name ?? "全部项目")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $searchText, prompt: "搜索提示词或任务 ID")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { filterMenu }
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }.foregroundStyle(FrameMarkTheme.gold)
                }
            }
        }
    }

    private var filterMenu: some View {
        Menu {
            Toggle(isOn: $favoritesOnly) { Label("只看收藏", systemImage: "heart.fill") }
            Picker("画幅", selection: $aspectFilter) {
                ForEach(GenerationAspectFilter.allCases) { Text($0.title).tag($0) }
            }
            Picker("时长", selection: $durationFilter) {
                ForEach(GenerationDurationFilter.allCases) { Text($0.title).tag($0) }
            }
            Divider()
            Button("清除筛选", systemImage: "arrow.counterclockwise") {
                favoritesOnly = false
                aspectFilter = .all
                durationFilter = .all
            }
            .disabled(!hasActiveFilters)
        } label: {
            Image(systemName: hasActiveFilters ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                .foregroundStyle(FrameMarkTheme.gold)
        }
        .accessibilityLabel(hasActiveFilters ? "筛选，已启用" : "筛选")
    }

    private func emptyState(_ title: String, icon: String, detail: String) -> some View {
        ContentUnavailableView(title, systemImage: icon, description: Text(detail))
    }
}

private struct GenerationRecordList: View {
    let records: [GenerationHistoryRecord]

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 10) {
                ForEach(records) { GenerationRecordRow(record: $0) }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        }
        .scrollIndicators(.hidden)
    }
}

private struct GenerationRecordRow: View {
    let record: GenerationHistoryRecord
    @EnvironmentObject private var history: GenerationHistoryStore

    var body: some View {
        HStack(spacing: 8) {
            NavigationLink {
                GenerationHistoryDetailView(record: record)
            } label: {
                HStack(alignment: .top, spacing: 12) {
                    VideoPreviewImage(url: record.playbackURL)
                        .frame(width: 106, height: 82)
                        .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
                        .overlay {
                            Image(systemName: "play.fill")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(width: 30, height: 30)
                                .background(.black.opacity(0.42))
                                .clipShape(Circle())
                        }

                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Text(record.createdAt.formatted(date: .abbreviated, time: .shortened))
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(FrameMarkTheme.cinematicText)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            Image(systemName: record.hasCachedVideo ? "internaldrive.fill" : "network")
                                .font(.caption2)
                                .foregroundStyle(FrameMarkTheme.gold)
                        }
                        Text(record.prompt)
                            .font(.caption)
                            .foregroundStyle(FrameMarkTheme.cinematicMuted)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        HStack(spacing: 5) {
                            recordTag("\(record.durationSeconds) 秒")
                            recordTag(record.aspectRatio.hasPrefix("9:16") ? "竖屏" : "横屏")
                            recordTag(String(format: "%.1f MP", record.megapixels))
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Button {
                withAnimation(.snappy(duration: 0.22)) { history.toggleFavorite(recordID: record.id) }
            } label: {
                Image(systemName: isFavorite ? "heart.fill" : "heart")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(isFavorite ? FrameMarkTheme.gold : FrameMarkTheme.cinematicMuted)
                    .frame(width: 38, height: 38)
                    .background(FrameMarkTheme.cinematicRaised)
                    .clipShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isFavorite ? "取消收藏" : "收藏")
        }
        .padding(10)
        .background(FrameMarkTheme.cinematicSurface)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(FrameMarkTheme.cinematicLine.opacity(0.82), lineWidth: 1)
        }
        .shadow(color: FrameMarkTheme.goldDeep.opacity(0.06), radius: 10, y: 5)
        .contextMenu { recordContextMenu }
    }

    private var isFavorite: Bool { history.isFavorite(record.id) }

    private func recordTag(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 9, weight: .semibold))
            .foregroundStyle(FrameMarkTheme.cinematicMuted)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(FrameMarkTheme.cinematicRaised)
            .clipShape(Capsule())
    }

    @ViewBuilder
    private var recordContextMenu: some View {
        Button(isFavorite ? "取消收藏" : "收藏", systemImage: isFavorite ? "heart.slash" : "heart") {
            history.toggleFavorite(recordID: record.id)
        }
        ShareLink(item: record.playbackURL) { Label("分享视频", systemImage: "square.and.arrow.up") }
        Button("删除生成记录", systemImage: "trash", role: .destructive) {
            history.delete(recordsWithIDs: [record.id])
        }
    }
}

private struct GenerationAssetMasonryGrid: View {
    let records: [GenerationHistoryRecord]

    var body: some View {
        GeometryReader { proxy in
            let itemWidth = (proxy.size.width - 44) / 2
            let columns = distributedColumns(itemWidth: itemWidth)
            ScrollView {
                HStack(alignment: .top, spacing: 12) {
                    LazyVStack(spacing: 12) {
                        ForEach(columns.left) { GenerationAssetTile(record: $0) }
                    }
                    .frame(width: itemWidth)
                    LazyVStack(spacing: 12) {
                        ForEach(columns.right) { GenerationAssetTile(record: $0) }
                    }
                    .frame(width: itemWidth)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            }
            .scrollIndicators(.hidden)
        }
    }

    private func distributedColumns(itemWidth: CGFloat) -> (left: [GenerationHistoryRecord], right: [GenerationHistoryRecord]) {
        var left: [GenerationHistoryRecord] = []
        var right: [GenerationHistoryRecord] = []
        var leftHeight: CGFloat = 0
        var rightHeight: CGFloat = 0
        for record in records {
            let estimatedHeight = itemWidth / record.previewAspectRatio
            if leftHeight <= rightHeight {
                left.append(record)
                leftHeight += estimatedHeight
            } else {
                right.append(record)
                rightHeight += estimatedHeight
            }
        }
        return (left, right)
    }
}

private struct GenerationAssetTile: View {
    let record: GenerationHistoryRecord
    @EnvironmentObject private var history: GenerationHistoryStore

    var body: some View {
        NavigationLink {
            GenerationHistoryDetailView(record: record)
        } label: {
            ZStack {
                VideoPreviewImage(url: record.playbackURL)
                    .aspectRatio(record.previewAspectRatio, contentMode: .fit)
                    .frame(maxWidth: .infinity)
                LinearGradient(colors: [.clear, .black.opacity(0.64)], startPoint: .center, endPoint: .bottom)
                Image(systemName: "play.fill")
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(.black.opacity(0.48))
                    .clipShape(Circle())
                VStack {
                    HStack {
                        if isFavorite {
                            Image(systemName: "heart.fill")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(FrameMarkTheme.champagneLight)
                                .frame(width: 28, height: 28)
                                .background(.black.opacity(0.4))
                                .clipShape(Circle())
                        }
                        Spacer()
                    }
                    Spacer()
                    HStack(alignment: .bottom) {
                        Text("\(record.durationSeconds) 秒")
                        Spacer(minLength: 6)
                        Text(record.createdAt.formatted(date: .numeric, time: .omitted))
                    }
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.white)
                }
                .padding(10)
            }
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(FrameMarkTheme.cinematicLine, lineWidth: 1)
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button(isFavorite ? "取消收藏" : "收藏", systemImage: isFavorite ? "heart.slash" : "heart") {
                history.toggleFavorite(recordID: record.id)
            }
            ShareLink(item: record.playbackURL) { Label("分享视频", systemImage: "square.and.arrow.up") }
            Button("删除生成记录", systemImage: "trash", role: .destructive) {
                history.delete(recordsWithIDs: [record.id])
            }
        }
    }

    private var isFavorite: Bool { history.isFavorite(record.id) }
}

private struct VideoPreviewImage: View {
    let url: URL
    @State private var thumbnail: UIImage?

    var body: some View {
        ZStack {
            if let thumbnail {
                Image(uiImage: thumbnail).resizable().scaledToFill()
            } else {
                LinearGradient(
                    colors: [FrameMarkTheme.cinematicRaised, FrameMarkTheme.cinematicSurface],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                Image(systemName: "video.fill").font(.title2).foregroundStyle(FrameMarkTheme.gold.opacity(0.75))
            }
        }
        .clipped()
        .task(id: url) {
            let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 720, height: 720)
            guard let result = try? await generator.image(at: CMTime(seconds: 0.2, preferredTimescale: 600)) else { return }
            thumbnail = UIImage(cgImage: result.image)
        }
    }
}

private extension GenerationHistoryRecord {
    var previewAspectRatio: CGFloat {
        let values = aspectRatio.split(separator: ":").compactMap { Double($0) }
        guard values.count == 2, values[1] > 0 else { return 16 / 9 }
        return values[0] / values[1]
    }
}

private struct GenerationHistoryDetailView: View {
    let record: GenerationHistoryRecord
    @EnvironmentObject private var history: GenerationHistoryStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VideoPlayer(player: AVPlayer(url: record.playbackURL))
                    .frame(height: 260)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                HStack(spacing: 8) {
                    Label(record.hasCachedVideo ? "视频已保存到本机" : "从 ComfyUI 在线播放", systemImage: record.hasCachedVideo ? "internaldrive.fill" : "network")
                    Spacer()
                    ShareLink(item: record.playbackURL) { Label("分享", systemImage: "square.and.arrow.up") }
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(FrameMarkTheme.gold)
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("实际提示词").font(.headline)
                        Spacer()
                        Button { UIPasteboard.general.string = record.prompt } label: {
                            Label("复制", systemImage: "doc.on.doc")
                        }
                        .font(.caption.weight(.bold))
                        .foregroundStyle(FrameMarkTheme.gold)
                    }
                    Text(record.prompt)
                        .font(.caption.monospaced())
                        .foregroundStyle(FrameMarkTheme.cinematicText)
                        .textSelection(.enabled)
                }
                .cinematicPanel()
                VStack(alignment: .leading, spacing: 8) {
                    Text("生成参数").font(.headline)
                    Text("\(record.durationSeconds) 秒 · \(record.aspectRatio) · \(String(format: "%.1f MP", record.megapixels))")
                    Text(record.referenceMode == "max" ? "参考图最高保真" : "参考图匹配尺寸")
                    Text(record.useLightningLoRA ? "极速 4 步已开启" : "标准生成")
                    Text("任务 ID：\(record.taskID)").textSelection(.enabled)
                }
                .font(.caption)
                .foregroundStyle(FrameMarkTheme.cinematicMuted)
                .cinematicPanel()
            }
            .padding(16)
        }
        .background(FrameMarkTheme.cinematicBackground)
        .navigationTitle("生成详情")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { history.toggleFavorite(recordID: record.id) } label: {
                    Image(systemName: history.isFavorite(record.id) ? "heart.fill" : "heart")
                        .foregroundStyle(FrameMarkTheme.gold)
                }
                .accessibilityLabel(history.isFavorite(record.id) ? "取消收藏" : "收藏")
            }
        }
    }
}
