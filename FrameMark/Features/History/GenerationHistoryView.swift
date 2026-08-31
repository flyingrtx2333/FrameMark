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
                    List {
                        ForEach(visibleRecords) { record in
                            NavigationLink {
                                GenerationHistoryDetailView(record: record)
                            } label: {
                                GenerationHistoryRow(record: record)
                            }
                            .listRowBackground(FrameMarkTheme.cinematicRaised)
                        }
                        .onDelete { offsets in
                            let recordsToDelete = offsets.map { visibleRecords[$0].id }
                            history.delete(recordsWithIDs: recordsToDelete)
                        }
                    }
                    .scrollContentBackground(.hidden)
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
