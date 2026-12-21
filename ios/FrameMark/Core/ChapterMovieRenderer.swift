import AVFoundation
import CoreGraphics
import CoreVideo
import Foundation

/// Offline H.264 photo-letter renderer. It never makes a network or model request.
actor ChapterMovieRenderer {
    private var rendering = false

    func poster(scene: ChapterScene, draft: LifeChapter, assets: URL) throws -> CGImage {
        try ChapterFramePainter.render(scene: scene, draft: draft, photograph: photo(scene, assets: assets), width: 360, height: 640)
    }

    func export(draft: LifeChapter, assets: URL, destination: URL, width: Int = 720, height: Int = 1280,
                framesPerSecond: Int = 15, progress: @escaping @Sendable (Double) async -> Void = { _ in }) async throws -> Double {
        guard !rendering else { throw ChapterError.busy }
        guard width >= 160, height >= 160, width <= 1080, height <= 1920, width % 2 == 0, height % 2 == 0,
              (1...30).contains(framesPerSecond), destination.isFileURL,
              !FileManager.default.fileExists(atPath: destination.path),
              (try? destination.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) != true else { throw ChapterError.unsafePath }
        let timeline = try ChapterPlanner.make(draft)
        rendering = true
        let folder = destination.deletingLastPathComponent().appendingPathComponent(".render-\(UUID())", isDirectory: true)
        defer { rendering = false; try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let silent = folder.appendingPathComponent("silent.mp4")
        let duration = try await writeVideo(draft: draft, timeline: timeline, assets: assets, output: silent,
                                            width: width, height: height, fps: framesPerSecond, progress: progress)
        try Task.checkCancellation()
        var final = silent
        if let voice = draft.voice {
            let audio = try localAsset(voice.fileName, assets: assets)
            let mixed = folder.appendingPathComponent("voiced.mp4")
            try await addVoice(audio, video: silent, output: mixed)
            final = mixed
        }
        let result = AVURLAsset(url: final)
        let actualDuration = try await result.load(.duration).seconds
        let tracks = try await result.loadTracks(withMediaType: .video)
        guard !tracks.isEmpty, actualDuration.isFinite, abs(actualDuration - duration) < 0.25 else { throw ChapterError.exportFailed }
        try Task.checkCancellation()
        try FileManager.default.moveItem(at: final, to: destination)
        await progress(1)
        return actualDuration
    }

    private func writeVideo(draft: LifeChapter, timeline: ChapterTimeline, assets: URL, output: URL,
                            width: Int, height: Int, fps: Int,
                            progress: @escaping @Sendable (Double) async -> Void) async throws -> Double {
        let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 2_400_000, AVVideoMaxKeyFrameIntervalKey: fps * 2]
        ])
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB,
            kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
            kCVPixelBufferCGImageCompatibilityKey as String: true, kCVPixelBufferCGBitmapContextCompatibilityKey as String: true
        ])
        guard writer.canAdd(input) else { throw ChapterError.exportFailed }
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? ChapterError.exportFailed }
        writer.startSession(atSourceTime: .zero)
        do {
            let lengths = timeline.scenes.map { max(1, Int(ceil($0.duration * Double(fps)))) }
            let totalFrames = lengths.reduce(0, +)
            var frameIndex = 0
            var previous: CGImage?
            for (index, scene) in timeline.scenes.enumerated() {
                try Task.checkCancellation()
                let photograph = try photo(scene, assets: assets)
                let image = try ChapterFramePainter.render(scene: scene, draft: draft, photograph: photograph, width: width, height: height)
                let still = try pixelBuffer(image: image, previous: nil, alpha: 1, width: width, height: height)
                let transitionFrames = min(max(1, fps * 2 / 5), lengths[index] / 3)
                for localFrame in 0..<lengths[index] {
                    try Task.checkCancellation()
                    let deadline = ContinuousClock.now.advanced(by: .seconds(15))
                    while !input.isReadyForMoreMediaData {
                        guard writer.status == .writing, ContinuousClock.now < deadline else { throw writer.error ?? ChapterError.exportFailed }
                        try await Task.sleep(for: .milliseconds(4))
                    }
                    let buffer: CVPixelBuffer
                    if let previous, localFrame < transitionFrames {
                        buffer = try pixelBuffer(image: image, previous: previous,
                            alpha: CGFloat(localFrame + 1) / CGFloat(transitionFrames), width: width, height: height)
                    } else { buffer = still }
                    guard adaptor.append(buffer, withPresentationTime: CMTime(value: Int64(frameIndex), timescale: Int32(fps))) else {
                        throw writer.error ?? ChapterError.exportFailed
                    }
                    frameIndex += 1
                    if frameIndex % fps == 0 {
                        await progress(Double(frameIndex) / Double(totalFrames) * (draft.voice == nil ? 0.97 : 0.85))
                        await Task.yield()
                    }
                }
                previous = image
            }
            let end = CMTime(value: Int64(totalFrames), timescale: Int32(fps))
            writer.endSession(atSourceTime: end)
            input.markAsFinished()
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                writer.finishWriting { continuation.resume() }
            }
            guard writer.status == .completed else { throw writer.error ?? ChapterError.exportFailed }
            return end.seconds
        } catch { writer.cancelWriting(); throw error }
    }

    private func pixelBuffer(image: CGImage, previous: CGImage?, alpha: CGFloat, width: Int, height: Int) throws -> CVPixelBuffer {
        var buffer: CVPixelBuffer?
        let status = CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32ARGB,
            [kCVPixelBufferCGImageCompatibilityKey: true, kCVPixelBufferCGBitmapContextCompatibilityKey: true] as CFDictionary, &buffer)
        guard status == kCVReturnSuccess, let buffer else { throw ChapterError.exportFailed }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height,
            bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue) else { throw ChapterError.exportFailed }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        if let previous { context.draw(previous, in: rect) }
        context.setAlpha(alpha); context.draw(image, in: rect)
        return buffer
    }

    private func addVoice(_ voice: URL, video: URL, output: URL) async throws {
        let movie = AVURLAsset(url: video), audio = AVURLAsset(url: voice)
        let duration = try await movie.load(.duration), audioDuration = try await audio.load(.duration)
        guard let sourceVideo = try await movie.loadTracks(withMediaType: .video).first,
              let sourceAudio = try await audio.loadTracks(withMediaType: .audio).first else { throw ChapterError.invalidVoice }
        let composition = AVMutableComposition()
        guard let videoTrack = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
              let audioTrack = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else { throw ChapterError.exportFailed }
        try videoTrack.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: sourceVideo, at: .zero)
        // The planner expands the film for the whole recording; do not silently cut the author's last words.
        guard audioDuration.seconds <= duration.seconds + 0.1 else { throw ChapterError.invalidVoice }
        try audioTrack.insertTimeRange(CMTimeRange(start: .zero, duration: audioDuration), of: sourceAudio, at: .zero)
        guard let session = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetHighestQuality) else { throw ChapterError.exportFailed }
        session.outputURL = output; session.outputFileType = .mp4; session.shouldOptimizeForNetworkUse = true
        session.exportAsynchronously { }
        do {
            let deadline = ContinuousClock.now.advanced(by: .seconds(180))
            while [.unknown, .waiting, .exporting].contains(session.status) {
                guard ContinuousClock.now < deadline else { throw ChapterError.exportFailed }
                try await Task.sleep(for: .milliseconds(50))
            }
            try Task.checkCancellation()
            guard session.status == .completed else { throw session.error ?? ChapterError.exportFailed }
        } catch { session.cancelExport(); throw error }
    }

    private func photo(_ scene: ChapterScene, assets: URL) throws -> CGImage? {
        guard let name = scene.photoFileName else { return nil }
        let url = try localAsset(name, assets: assets)
        guard let image = ImageDownsampler.image(from: try Data(contentsOf: url), maximumPixels: 1440) else { throw ChapterError.missingAsset }
        return image
    }
    private func localAsset(_ name: String, assets: URL) throws -> URL {
        guard ChapterPaths.isOwnedName(name, prefix: "photo-", extensions: ["jpg"]) ||
                ChapterPaths.isOwnedName(name, prefix: "voice-", extensions: ChapterPaths.audioExtensions) else { throw ChapterError.unsafePath }
        let url = assets.appendingPathComponent(name)
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true else { throw ChapterError.missingAsset }
        return url
    }
}
