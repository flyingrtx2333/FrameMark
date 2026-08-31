import AVFoundation
import AVKit
import SwiftUI
import UIKit

struct GenerationHistoryView: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var history: GenerationHistoryStore
    @EnvironmentObject private var projectStore: ProjectStore

    private var visibleRecords: [GenerationHistoryRecord] {
        history.records(for: projectStore.selectedProjectID)
    }

    var body: some View {
        NavigationStack {
            Group {
                if visibleRecords.isEmpty {
                    ContentUnavailableView(
                        "还没有生成记录",
                        systemImage: "clock.arrow.circlepath",
                        description: Text("成功生成的视频会自动保存在这里。")
                    )
                } else {
                    GenerationHistoryMasonryGrid(records: visibleRecords)
                }
            }
            .background(FrameMarkTheme.cinematicBackground)
            .navigationTitle("\(projectStore.selectedProject?.name ?? "全部项目") · 历史")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                        .foregroundStyle(FrameMarkTheme.gold)
                }
            }
        }
    }
}

private struct GenerationHistoryMasonryGrid: View {
    let records: [GenerationHistoryRecord]

    var body: some View {
        GeometryReader { proxy in
            let itemWidth = (proxy.size.width - 44) / 2
            let columns = distributedColumns(for: records, itemWidth: itemWidth)

            ScrollView {
                HStack(alignment: .top, spacing: 12) {
                    LazyVStack(spacing: 12) {
                        ForEach(columns.left) { record in
                            GenerationHistoryTile(record: record)
                        }
                    }
                    .frame(width: itemWidth)

                    LazyVStack(spacing: 12) {
                        ForEach(columns.right) { record in
                            GenerationHistoryTile(record: record)
                        }
                    }
                    .frame(width: itemWidth)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 16)
            }
            .scrollIndicators(.hidden)
        }
    }

    private func distributedColumns(
        for records: [GenerationHistoryRecord],
        itemWidth: CGFloat
    ) -> (left: [GenerationHistoryRecord], right: [GenerationHistoryRecord]) {
        var left: [GenerationHistoryRecord] = []
        var right: [GenerationHistoryRecord] = []
        var leftHeight: CGFloat = 0
        var rightHeight: CGFloat = 0

        for record in records {
            let estimatedHeight = itemWidth / record.previewAspectRatio + 82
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

private struct GenerationHistoryTile: View {
    let record: GenerationHistoryRecord
    @EnvironmentObject private var history: GenerationHistoryStore

    var body: some View {
        NavigationLink {
            GenerationHistoryDetailView(record: record)
        } label: {
            VStack(alignment: .leading, spacing: 9) {
                ZStack(alignment: .bottomLeading) {
                    VideoPreviewImage(url: record.playbackURL)
                        .aspectRatio(record.previewAspectRatio, contentMode: .fit)
                        .frame(maxWidth: .infinity)

                    LinearGradient(
                        colors: [.clear, .black.opacity(0.62)],
                        startPoint: .center,
                        endPoint: .bottom
                    )

                    HStack {
                        Text("\(record.durationSeconds) 秒")
                            .font(.caption2.weight(.bold))
                        Spacer()
                        Image(systemName: "play.fill")
                            .font(.caption.weight(.bold))
                    }
                    .foregroundStyle(.white)
                    .padding(9)
                }
                .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))

                Text(record.prompt)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(FrameMarkTheme.cinematicText)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .padding(.horizontal, 10)

                HStack(spacing: 5) {
                    Text(record.createdAt.formatted(date: .abbreviated, time: .omitted))
                    Text("·")
                    Text(record.aspectRatio)
                    Spacer(minLength: 0)
                    Image(systemName: record.hasCachedVideo ? "internaldrive.fill" : "network")
                }
                .font(.caption2.weight(.medium))
                .foregroundStyle(FrameMarkTheme.cinematicMuted)
                .padding(.horizontal, 10)
                .padding(.bottom, 10)
            }
            .background(FrameMarkTheme.cinematicRaised)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(FrameMarkTheme.cinematicLine, lineWidth: 1)
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button("删除生成记录", systemImage: "trash", role: .destructive) {
                history.delete(recordsWithIDs: [record.id])
            }
        }
    }
}

private struct VideoPreviewImage: View {
    let url: URL
    @State private var thumbnail: UIImage?

    var body: some View {
        ZStack {
            if let thumbnail {
                Image(uiImage: thumbnail)
                    .resizable()
                    .scaledToFill()
            } else {
                LinearGradient(
                    colors: [FrameMarkTheme.cinematicRaised, FrameMarkTheme.cinematicSurface],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                Image(systemName: "video.fill")
                    .font(.title2)
                    .foregroundStyle(FrameMarkTheme.gold.opacity(0.75))
            }
        }
        .clipped()
        .task(id: url) {
            let asset = AVURLAsset(url: url)
            let generator = AVAssetImageGenerator(asset: asset)
            generator.appliesPreferredTrackTransform = true
            generator.maximumSize = CGSize(width: 720, height: 720)
            let time = CMTime(seconds: 0.2, preferredTimescale: 600)
            guard let result = try? await generator.image(at: time) else { return }
            thumbnail = UIImage(cgImage: result.image)
        }
    }
}

private extension GenerationHistoryRecord {
    var previewAspectRatio: CGFloat {
        let values = aspectRatio
            .split(separator: ":")
            .compactMap { Double($0) }
        guard values.count == 2, values[1] > 0 else { return 16 / 9 }
        return values[0] / values[1]
    }
}

private struct GenerationHistoryRow: View {
    let record: GenerationHistoryRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(record.createdAt.formatted(date: .abbreviated, time: .shortened))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(FrameMarkTheme.cinematicText)
                Spacer()
                Label(record.hasCachedVideo ? "已保存" : "可在线播放", systemImage: record.hasCachedVideo ? "internaldrive.fill" : "network")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(FrameMarkTheme.gold)
            }
            Text(record.prompt)
                .font(.caption)
                .foregroundStyle(FrameMarkTheme.cinematicMuted)
                .lineLimit(2)
            HStack(spacing: 6) {
                historyTag("\(record.durationSeconds) 秒")
                historyTag(record.aspectRatio.hasPrefix("9:16") ? "竖屏 9:16" : "横屏 16:9")
                historyTag(String(format: "%.1f MP", record.megapixels))
            }
        }
        .padding(.vertical, 5)
    }

    private func historyTag(_ title: String) -> some View {
        Text(title)
            .font(.caption2.weight(.medium))
            .foregroundStyle(FrameMarkTheme.cinematicMuted)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(FrameMarkTheme.cinematicSurface)
            .clipShape(Capsule())
    }
}

private struct GenerationHistoryDetailView: View {
    let record: GenerationHistoryRecord

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VideoPlayer(player: AVPlayer(url: record.playbackURL))
                    .frame(height: 260)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))

                HStack(spacing: 8) {
                    Label(record.hasCachedVideo ? "视频已保存到本机" : "从 ComfyUI 在线播放", systemImage: record.hasCachedVideo ? "internaldrive.fill" : "network")
                    Spacer()
                    ShareLink(item: record.playbackURL) {
                        Label("分享", systemImage: "square.and.arrow.up")
                    }
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(FrameMarkTheme.gold)

                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("实际提示词")
                            .font(.headline)
                        Spacer()
                        Button {
                            UIPasteboard.general.string = record.prompt
                        } label: {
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
                    Text("任务 ID：\(record.taskID)")
                        .textSelection(.enabled)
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
    }
}
