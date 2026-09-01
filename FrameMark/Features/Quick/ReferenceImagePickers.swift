import AVFoundation
import SwiftUI
import UIKit

struct CameraImagePicker: UIViewControllerRepresentable {
    let onSelect: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator {
        Coordinator(onSelect: onSelect, dismiss: dismiss)
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let onSelect: (UIImage) -> Void
        let dismiss: DismissAction

        init(onSelect: @escaping (UIImage) -> Void, dismiss: DismissAction) {
            self.onSelect = onSelect
            self.dismiss = dismiss
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            if let image = info[.originalImage] as? UIImage {
                onSelect(image)
            }
            dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            dismiss()
        }
    }
}

struct HistoryFramePickerView: View {
    let records: [GenerationHistoryRecord]
    let onSelect: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if records.isEmpty {
                    ContentUnavailableView(
                        "还没有生成记录",
                        systemImage: "clock.arrow.circlepath",
                        description: Text("生成视频后，可以在这里选择其中一帧。")
                    )
                } else {
                    ScrollView {
                        LazyVGrid(
                            columns: [GridItem(.adaptive(minimum: 150), spacing: 12)],
                            spacing: 12
                        ) {
                            ForEach(records) { record in
                                NavigationLink {
                                    VideoFrameSelectionView(record: record) { image in
                                        onSelect(image)
                                        dismiss()
                                    }
                                } label: {
                                    HistoryFrameRecordTile(record: record)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(16)
                    }
                    .scrollIndicators(.hidden)
                }
            }
            .background(FrameMarkTheme.cinematicBackground)
            .navigationTitle("从历史记录中选择")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                        .foregroundStyle(FrameMarkTheme.gold)
                }
            }
        }
    }
}

private struct HistoryFrameRecordTile: View {
    let record: GenerationHistoryRecord
    @State private var thumbnail: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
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

                Image(systemName: "slider.horizontal.3")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(.black.opacity(0.5))
                    .clipShape(Circle())
            }
            .aspectRatio(previewAspectRatio, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .clipped()
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))

            HStack(spacing: 6) {
                Text("\(record.durationSeconds) 秒")
                Spacer()
                Text(record.createdAt.formatted(date: .numeric, time: .omitted))
            }
            .font(.caption2.weight(.semibold))
            .foregroundStyle(FrameMarkTheme.cinematicMuted)
        }
        .padding(9)
        .background(FrameMarkTheme.cinematicSurface)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .stroke(FrameMarkTheme.cinematicLine, lineWidth: 1)
        }
        .task(id: record.playbackURL) {
            thumbnail = await frameImage(at: min(0.2, Double(record.durationSeconds)), maximumSize: 720)
        }
    }

    private var previewAspectRatio: CGFloat {
        let values = record.aspectRatio.split(separator: ":").compactMap { Double($0) }
        guard values.count == 2, values[1] > 0 else { return 16 / 9 }
        return values[0] / values[1]
    }

    private func frameImage(at seconds: Double, maximumSize: CGFloat) async -> UIImage? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: record.playbackURL))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: maximumSize, height: maximumSize)
        let time = CMTime(seconds: seconds, preferredTimescale: 600)
        guard let result = try? await generator.image(at: time) else { return nil }
        return UIImage(cgImage: result.image)
    }
}

private struct VideoFrameSelectionView: View {
    let record: GenerationHistoryRecord
    let onSelect: (UIImage) -> Void

    @State private var duration: Double = 0
    @State private var selectedTime: Double = 0
    @State private var previewImage: UIImage?
    @State private var loadingFrame = true
    @State private var errorMessage: String?
    @State private var frameTask: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 20) {
            ZStack {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(FrameMarkTheme.cinematicSurface)

                if let previewImage {
                    Image(uiImage: previewImage)
                        .resizable()
                        .scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                } else if loadingFrame {
                    ProgressView("正在读取视频")
                        .tint(FrameMarkTheme.gold)
                        .foregroundStyle(FrameMarkTheme.cinematicMuted)
                } else {
                    ContentUnavailableView(
                        "无法读取视频画面",
                        systemImage: "exclamationmark.triangle",
                        description: Text(errorMessage ?? "请稍后重试")
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: 430)
            .aspectRatio(previewAspectRatio, contentMode: .fit)

            VStack(spacing: 10) {
                Slider(value: $selectedTime, in: 0...max(duration, 0.01))
                    .tint(FrameMarkTheme.gold)
                    .disabled(duration <= 0)
                    .onChange(of: selectedTime) { _, value in
                        scheduleFrameUpdate(at: value)
                    }

                HStack {
                    Text(formatTime(selectedTime))
                    Spacer()
                    Text(formatTime(duration))
                }
                .font(.caption.monospacedDigit())
                .foregroundStyle(FrameMarkTheme.cinematicMuted)
            }

            Text("拖动时间轴，选择要用作参考图的视频帧")
                .font(.subheadline)
                .foregroundStyle(FrameMarkTheme.cinematicMuted)

            Spacer(minLength: 0)

            Button {
                guard let previewImage else { return }
                onSelect(previewImage)
            } label: {
                Label("添加这一帧", systemImage: "plus.circle.fill")
                    .font(.headline)
                    .foregroundStyle(previewImage == nil ? FrameMarkTheme.cinematicMuted : FrameMarkTheme.primaryButtonText)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background(previewImage == nil ? FrameMarkTheme.cinematicRaised : FrameMarkTheme.gold)
                    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(previewImage == nil || loadingFrame)
        }
        .padding(18)
        .background(FrameMarkTheme.cinematicBackground)
        .navigationTitle("选择视频帧")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: record.id) {
            await loadVideo()
        }
        .onDisappear {
            frameTask?.cancel()
        }
    }

    private var previewAspectRatio: CGFloat {
        let values = record.aspectRatio.split(separator: ":").compactMap { Double($0) }
        guard values.count == 2, values[1] > 0 else { return 16 / 9 }
        return values[0] / values[1]
    }

    private func loadVideo() async {
        loadingFrame = true
        errorMessage = nil
        let asset = AVURLAsset(url: record.playbackURL)
        do {
            let loadedDuration = try await asset.load(.duration).seconds
            duration = loadedDuration.isFinite ? max(0, loadedDuration) : Double(record.durationSeconds)
            await updateFrame(at: 0)
        } catch {
            loadingFrame = false
            errorMessage = error.localizedDescription
        }
    }

    private func scheduleFrameUpdate(at seconds: Double) {
        frameTask?.cancel()
        frameTask = Task {
            try? await Task.sleep(for: .milliseconds(90))
            guard !Task.isCancelled else { return }
            await updateFrame(at: seconds)
        }
    }

    @MainActor
    private func updateFrame(at seconds: Double) async {
        loadingFrame = true
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: record.playbackURL))
        generator.appliesPreferredTrackTransform = true
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        let lastAvailableTime = max(0, duration - (1 / 600))
        let time = CMTime(seconds: min(max(0, seconds), lastAvailableTime), preferredTimescale: 600)

        do {
            let result = try await generator.image(at: time)
            guard !Task.isCancelled else { return }
            previewImage = UIImage(cgImage: result.image)
            errorMessage = nil
        } catch {
            guard !Task.isCancelled else { return }
            errorMessage = error.localizedDescription
        }
        loadingFrame = false
    }

    private func formatTime(_ seconds: Double) -> String {
        guard seconds.isFinite else { return "0:00.0" }
        let minutes = Int(seconds) / 60
        let remainder = seconds - Double(minutes * 60)
        return String(format: "%d:%04.1f", minutes, remainder)
    }
}
