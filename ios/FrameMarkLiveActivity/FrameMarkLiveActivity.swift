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
            lockScreenView(context)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .activityBackgroundTint(FrameMarkActivityStyle.background)
                .activitySystemActionForegroundColor(.white)
                .widgetURL(generationURL(for: context.attributes.taskID))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 8) {
                        FrameMarkActivityLogo()
                        Text("帧章")
                            .font(.system(size: 13, weight: .semibold, design: .rounded))
                            .foregroundStyle(.white)
                    }
                    .padding(.leading, 9)
                    .padding(.top, 4)
                }

                DynamicIslandExpandedRegion(.trailing) {
                    activityProgressText(context, fontSize: 17)
                        .padding(.trailing, 10)
                        .padding(.top, 4)
                }

                DynamicIslandExpandedRegion(.bottom) {
                    expandedContent(context)
                        .padding(.horizontal, 11)
                        .padding(.bottom, 8)
                }
            } compactLeading: {
                activityProgressRing(context)
            } compactTrailing: {
                activityProgressValue(context)
            } minimal: {
                activityProgressRing(context, compact: true)
            }
            .widgetURL(generationURL(for: context.attributes.taskID))
            .keylineTint(tint(for: context.state.phase))
        }
    }

    private func lockScreenView(_ context: ActivityViewContext<GenerationActivityAttributes>) -> some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 11) {
                FrameMarkActivityLogo(size: 34)

                VStack(alignment: .leading, spacing: 2) {
                    Text("帧章")
                        .font(.system(size: 11, weight: .medium, design: .rounded))
                        .foregroundStyle(.white.opacity(0.55))
                    Text(title(for: context.state.phase))
                        .font(.system(size: 16, weight: .semibold, design: .rounded))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                }

                Spacer(minLength: 10)

                activityProgressText(context, fontSize: 23)
            }

            activityProgressBar(context, height: 6)

            HStack(spacing: 8) {
                Text(context.state.status)
                    .font(.system(size: 11, weight: .medium, design: .rounded))
                    .foregroundStyle(.white.opacity(0.68))
                    .lineLimit(1)

                Spacer(minLength: 8)

                Label {
                    Text(context.attributes.startedAt, style: .timer)
                        .monospacedDigit()
                } icon: {
                    Image(systemName: "clock")
                }
                .font(.system(size: 10, weight: .medium, design: .rounded))
                .foregroundStyle(.white.opacity(0.52))
            }
        }
    }

    private func expandedContent(_ context: ActivityViewContext<GenerationActivityAttributes>) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(title(for: context.state.phase))
                    .font(.system(size: 15, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .lineLimit(1)

                Spacer(minLength: 8)

                Label {
                    Text(context.attributes.startedAt, style: .timer)
                        .monospacedDigit()
                } icon: {
                    Image(systemName: "clock")
                }
                .font(.system(size: 10, weight: .medium, design: .rounded))
                .foregroundStyle(.white.opacity(0.5))
            }

            activityProgressBar(context, height: 6)

            Text(context.state.status)
                .font(.system(size: 11, weight: .medium, design: .rounded))
                .foregroundStyle(.white.opacity(0.62))
                .lineLimit(1)
        }
        .padding(.top, 2)
    }

    @ViewBuilder
    private func activityProgressText(
        _ context: ActivityViewContext<GenerationActivityAttributes>,
        fontSize: CGFloat
    ) -> some View {
        let accent = tint(for: context.state.phase)
        if usesEstimatedProgress(context.state.phase) {
            ProgressView(timerInterval: estimatedProgressInterval(context), countsDown: false)
                .progressViewStyle(
                    TimedProgressTextStyle(
                        tint: accent,
                        fontSize: fontSize,
                        minimumProgress: normalizedProgress(context.state.progress)
                    )
                )
        } else {
            Text(progressText(context.state.progress))
                .font(.system(size: fontSize, weight: .bold, design: .rounded).monospacedDigit())
                .foregroundStyle(accent)
                .contentTransition(.numericText())
        }
    }

    @ViewBuilder
    private func activityProgressBar(
        _ context: ActivityViewContext<GenerationActivityAttributes>,
        height: CGFloat
    ) -> some View {
        let accent = tint(for: context.state.phase)
        if usesEstimatedProgress(context.state.phase) {
            ProgressView(timerInterval: estimatedProgressInterval(context), countsDown: false)
                .progressViewStyle(
                    TimedProgressBarStyle(
                        tint: accent,
                        height: height,
                        minimumProgress: normalizedProgress(context.state.progress)
                    )
                )
        } else {
            GenerationProgressBar(progress: normalizedProgress(context.state.progress), tint: accent, height: height)
        }
    }

    @ViewBuilder
    private func activityProgressValue(
        _ context: ActivityViewContext<GenerationActivityAttributes>
    ) -> some View {
        let accent = tint(for: context.state.phase)
        if usesEstimatedProgress(context.state.phase) {
            ProgressView(timerInterval: estimatedProgressInterval(context), countsDown: false)
                .progressViewStyle(
                    TimedCompactProgressValueStyle(
                        tint: accent,
                        minimumProgress: normalizedProgress(context.state.progress)
                    )
                )
        } else {
            CompactProgressValue(progress: normalizedProgress(context.state.progress), tint: accent)
        }
    }

    @ViewBuilder
    private func activityProgressRing(
        _ context: ActivityViewContext<GenerationActivityAttributes>,
        compact: Bool = false
    ) -> some View {
        let accent = tint(for: context.state.phase)
        let phaseSymbol = symbol(for: context.state.phase)
        if usesEstimatedProgress(context.state.phase) {
            ProgressView(timerInterval: estimatedProgressInterval(context), countsDown: false)
                .progressViewStyle(
                    TimedProgressRingStyle(
                        symbol: phaseSymbol,
                        tint: accent,
                        compact: compact,
                        minimumProgress: normalizedProgress(context.state.progress)
                    )
                )
        } else {
            CompactProgressRing(
                progress: normalizedProgress(context.state.progress),
                symbol: phaseSymbol,
                tint: accent,
                compact: compact
            )
        }
    }

    private func usesEstimatedProgress(_ phase: GenerationActivityAttributes.ContentState.Phase) -> Bool {
        phase == .queued || phase == .generating
    }

    private func estimatedProgressInterval(
        _ context: ActivityViewContext<GenerationActivityAttributes>
    ) -> ClosedRange<Date> {
        let endDate = context.attributes.startedAt.addingTimeInterval(
            max(1, context.attributes.estimatedDuration) * (0.95 / 0.9)
        )
        return context.attributes.startedAt...endDate
    }

    private func normalizedProgress(_ progress: Double) -> Double {
        min(1, max(0, progress))
    }

    private func progressText(_ progress: Double) -> String {
        "\(Int((normalizedProgress(progress) * 100).rounded()))%"
    }

    private func generationURL(for taskID: String) -> URL? {
        URL(string: "framemark://generation/\(taskID)")
    }

    private func title(for phase: GenerationActivityAttributes.ContentState.Phase) -> String {
        switch phase {
        case .queued: "等待生成"
        case .generating: "正在生成视频"
        case .downloading: "正在保存视频"
        case .completed: "视频生成完成"
        case .failed: "生成未完成"
        }
    }

    private func symbol(for phase: GenerationActivityAttributes.ContentState.Phase) -> String {
        switch phase {
        case .queued: "clock.fill"
        case .generating: "sparkles"
        case .downloading: "arrow.down"
        case .completed: "checkmark"
        case .failed: "exclamationmark"
        }
    }

    private func tint(for phase: GenerationActivityAttributes.ContentState.Phase) -> Color {
        switch phase {
        case .completed: FrameMarkActivityStyle.success
        case .failed: FrameMarkActivityStyle.failure
        default: FrameMarkActivityStyle.gold
        }
    }
}

private enum FrameMarkActivityStyle {
    static let background = Color(red: 0.045, green: 0.045, blue: 0.055)
    static let gold = Color(red: 0.84, green: 0.67, blue: 0.35)
    static let success = Color(red: 0.35, green: 0.82, blue: 0.66)
    static let failure = Color(red: 0.92, green: 0.43, blue: 0.46)
    static let track = Color.white.opacity(0.14)
}

private func estimatedActivityProgress(
    _ fractionCompleted: Double?,
    minimumProgress: Double
) -> Double {
    let normalized = min(1, max(0, fractionCompleted ?? 0))
    let estimated = min(0.95, max(0.02, 0.02 + normalized * 0.93))
    return max(min(1, max(0, minimumProgress)), estimated)
}

private struct TimedProgressTextStyle: ProgressViewStyle {
    let tint: Color
    let fontSize: CGFloat
    let minimumProgress: Double

    func makeBody(configuration: Configuration) -> some View {
        let progress = estimatedActivityProgress(
            configuration.fractionCompleted,
            minimumProgress: minimumProgress
        )
        Text("\(Int((progress * 100).rounded()))%")
            .font(.system(size: fontSize, weight: .bold, design: .rounded).monospacedDigit())
            .foregroundStyle(tint)
            .contentTransition(.numericText())
    }
}

private struct TimedProgressBarStyle: ProgressViewStyle {
    let tint: Color
    let height: CGFloat
    let minimumProgress: Double

    func makeBody(configuration: Configuration) -> some View {
        GenerationProgressBar(
            progress: estimatedActivityProgress(
                configuration.fractionCompleted,
                minimumProgress: minimumProgress
            ),
            tint: tint,
            height: height
        )
    }
}

private struct TimedCompactProgressValueStyle: ProgressViewStyle {
    let tint: Color
    let minimumProgress: Double

    func makeBody(configuration: Configuration) -> some View {
        CompactProgressValue(
            progress: estimatedActivityProgress(
                configuration.fractionCompleted,
                minimumProgress: minimumProgress
            ),
            tint: tint
        )
    }
}

private struct TimedProgressRingStyle: ProgressViewStyle {
    let symbol: String
    let tint: Color
    let compact: Bool
    let minimumProgress: Double

    func makeBody(configuration: Configuration) -> some View {
        CompactProgressRing(
            progress: estimatedActivityProgress(
                configuration.fractionCompleted,
                minimumProgress: minimumProgress
            ),
            symbol: symbol,
            tint: tint,
            compact: compact
        )
    }
}

private struct FrameMarkActivityLogo: View {
    var size: CGFloat = 28

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(FrameMarkActivityStyle.gold.opacity(0.12))
                .overlay {
                    RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                        .stroke(FrameMarkActivityStyle.gold.opacity(0.8), lineWidth: 1)
                }

            Image(systemName: "play.fill")
                .font(.system(size: size * 0.32, weight: .bold))
                .foregroundStyle(FrameMarkActivityStyle.gold)
                .offset(x: size * 0.025)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

private struct GenerationProgressBar: View {
    let progress: Double
    let tint: Color
    var height: CGFloat = 5

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule(style: .continuous)
                    .fill(FrameMarkActivityStyle.track)

                Capsule(style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [tint.opacity(0.72), tint],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .frame(width: fillWidth(in: geometry.size.width))
                    .shadow(color: tint.opacity(0.3), radius: 4)
            }
        }
        .frame(height: height)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("生成进度")
        .accessibilityValue("\(Int((progress * 100).rounded()))%")
    }

    private func fillWidth(in totalWidth: CGFloat) -> CGFloat {
        guard progress > 0 else { return 0 }
        return min(totalWidth, max(height, totalWidth * min(1, max(0, progress))))
    }
}

private struct CompactProgressValue: View {
    let progress: Double
    let tint: Color

    var body: some View {
        VStack(spacing: 2) {
            Text("\(Int((progress * 100).rounded()))%")
                .font(.system(size: 10, weight: .bold, design: .rounded).monospacedDigit())
                .foregroundStyle(tint)
                .contentTransition(.numericText())

            GenerationProgressBar(progress: progress, tint: tint, height: 2.5)
                .frame(width: 36)
        }
        .frame(width: 38)
    }
}

private struct CompactProgressRing: View {
    let progress: Double
    let symbol: String
    let tint: Color
    var compact = false

    var body: some View {
        ZStack {
            Circle()
                .stroke(FrameMarkActivityStyle.track, lineWidth: compact ? 1.6 : 2)

            Circle()
                .trim(from: 0, to: max(progress, 0.025))
                .stroke(tint, style: StrokeStyle(lineWidth: compact ? 1.6 : 2, lineCap: .round))
                .rotationEffect(.degrees(-90))

            Image(systemName: symbol)
                .font(.system(size: compact ? 6 : 7, weight: .bold))
                .foregroundStyle(tint)
        }
        .frame(width: compact ? 18 : 21, height: compact ? 18 : 21)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("生成进度 \(Int((progress * 100).rounded()))%")
    }
}
