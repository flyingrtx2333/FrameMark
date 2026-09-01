import ActivityKit
import SwiftUI
import WidgetKit

@main
struct FrameMarkLiveActivityBundle: WidgetBundle {
    var body: some Widget {
        GenerationLiveActivityWidget()
    }
}

struct GenerationLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: GenerationActivityAttributes.self) { context in
            HStack(spacing: 12) {
                Image(systemName: symbol(for: context.state.phase))
                    .font(.title3.weight(.bold))
                    .foregroundStyle(.yellow)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title(for: context.state.phase))
                        .font(.headline)
                    Text(context.state.status)
                        .font(.caption)
                        .lineLimit(1)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Text(context.attributes.startedAt, style: .timer)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 2)
            .widgetURL(URL(string: "framemark://generation/\(context.attributes.taskID)"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: symbol(for: context.state.phase))
                        .foregroundStyle(.yellow)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.attributes.startedAt, style: .timer)
                        .font(.caption.monospacedDigit())
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(title(for: context.state.phase)).font(.subheadline.weight(.semibold))
                            Spacer()
                            Text("\(Int((context.state.progress * 100).rounded()))%")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        ProgressView(value: context.state.progress)
                            .tint(.yellow)
                        Text(context.state.status)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            } compactLeading: {
                Image(systemName: symbol(for: context.state.phase))
                    .foregroundStyle(.yellow)
            } compactTrailing: {
                Text(context.attributes.startedAt, style: .timer)
                    .font(.caption2.monospacedDigit())
            } minimal: {
                Image(systemName: symbol(for: context.state.phase))
                    .foregroundStyle(.yellow)
            }
            .widgetURL(URL(string: "framemark://generation/\(context.attributes.taskID)"))
            .keylineTint(.yellow)
        }
    }

    private func title(for phase: GenerationActivityAttributes.ContentState.Phase) -> String {
        switch phase {
        case .queued: "视频正在排队"
        case .generating: "正在生成视频"
        case .downloading: "正在下载视频"
        case .completed: "视频生成完成"
        case .failed: "生成已结束"
        }
    }

    private func symbol(for phase: GenerationActivityAttributes.ContentState.Phase) -> String {
        switch phase {
        case .queued: "clock.fill"
        case .generating: "sparkles"
        case .downloading: "arrow.down.circle.fill"
        case .completed: "checkmark.circle.fill"
        case .failed: "exclamationmark.circle.fill"
        }
    }
}
