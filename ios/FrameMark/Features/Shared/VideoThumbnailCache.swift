import AVFoundation
import Foundation
import ImageIO

/// Decoded memory cache + disposable JPEG disk cache; never removes source videos.
actor VideoThumbnailCache {
    static let shared = VideoThumbnailCache()
    private final class Entry {
        let image: CGImage
        init(_ image: CGImage) { self.image = image }
    }
    private let memory = NSCache<NSString, Entry>()
    private let work = CoalescingWorkQueue<CGImage>(limit: 3)
    private let directory: URL
    private var didPrune = false
    private var writesSincePrune = 0
    private let renderImage: @Sendable (URL, Int) async throws -> CGImage
    private var memoryHits = 0
    private var generatedImages = 0

    struct Statistics: Sendable { let memoryHits: Int; let generatedImages: Int }
    func statistics() -> Statistics { Statistics(memoryHits: memoryHits, generatedImages: generatedImages) }

    init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("FrameMark Thumbnails", isDirectory: true),
         renderer: @escaping @Sendable (URL, Int) async throws -> CGImage = { url, pixels in
             try await ThumbnailRenderer().render(url: url, maximumPixels: pixels)
         }) {
        self.directory = directory
        self.renderImage = renderer
        memory.countLimit = 96
        // Charge decoded bitmap bytes rather than the much smaller compressed JPEG size.
        memory.totalCostLimit = 32 * 1_024 * 1_024
    }

    func image(for url: URL, maximumPixels: Int = MediaImagePolicy.videoPreviewPixels) async throws -> CGImage {
        try Task.checkCancellation()
        let interval = PerformanceTrace.signposter.beginInterval("ThumbnailRequest", id: PerformanceTrace.signposter.makeSignpostID())
        defer { PerformanceTrace.signposter.endInterval("ThumbnailRequest", interval) }
        let key = try ThumbnailIdentity.key(url: url, maximumPixels: maximumPixels)
        // Hot memory hits must not wait behind slow disk reads or three occupied video decoders.
        if let entry = memory.object(forKey: key as NSString) {
            memoryHits += 1
            return entry.image
        }
        return try await work.value(for: key) {
            try await self.loadOrGenerate(url: url, key: key, maximumPixels: maximumPixels)
        }
    }

    func removeMemoryImages() { memory.removeAllObjects() }

    private func loadOrGenerate(url: URL, key: String, maximumPixels: Int) async throws -> CGImage {
        try Task.checkCancellation()
        if !didPrune { pruneDiskCache(); didPrune = true }
        if let entry = memory.object(forKey: key as NSString) { return entry.image }
        let file = directory.appendingPathComponent(key + ".jpg")
        if let data = try? Data(contentsOf: file) {
            if let image = ImageDownsampler.image(from: data, maximumPixels: maximumPixels) {
                cache(image, key: key)
                // Modification time doubles as recency for disposable thumbnails.
                try? FileManager.default.setAttributes([.modificationDate: Date.now], ofItemAtPath: file.path)
                return image
            }
            try? FileManager.default.removeItem(at: file) // Corrupt cache only; source remains untouched.
        }
        let image = try await renderImage(url, maximumPixels)
        generatedImages += 1
        try Task.checkCancellation()
        cache(image, key: key)
        if let data = ImageDownsampler.jpeg(from: image, quality: 0.8) {
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                try data.write(to: file, options: .atomic)
                writesSincePrune += 1
                if writesSincePrune >= 20 { pruneDiskCache(); writesSincePrune = 0 }
            } catch { /* Cache persistence is optional; still display a successfully generated preview. */ }
        }
        return image
    }

    private func cache(_ image: CGImage, key: String) {
        memory.setObject(Entry(image), forKey: key as NSString, cost: image.bytesPerRow * image.height)
    }

    private func pruneDiskCache() {
        guard let files = try? FileManager.default.contentsOfDirectory(at: directory,
            includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey]) else { return }
        let entries = files.compactMap { url -> (URL, Int, Date)? in
            // Only generated SHA-256 JPEG filenames belong to this cache.
            let stem = url.deletingPathExtension().lastPathComponent
            guard url.pathExtension == "jpg", stem.count == 64, stem.allSatisfy({ $0.isHexDigit }),
                  let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey]),
                  values.isRegularFile == true, values.isSymbolicLink != true else { return nil }
            return (url, values.fileSize ?? 0, values.contentModificationDate ?? .distantPast)
        }.sorted { $0.2 < $1.2 }
        var size = entries.reduce(0) { $0 + $1.1 }
        let cutoff = Date.now.addingTimeInterval(-30 * 86_400)
        let overBudget = size > 80 * 1_024 * 1_024
        for (url, bytes, date) in entries {
            guard date < cutoff || (overBudget && size > 64 * 1_024 * 1_024) else { continue }
            do { try FileManager.default.removeItem(at: url); size -= bytes } catch { continue }
        }
    }
}

/// Confine generator creation, request registration and cancellation to one executor.
private actor ThumbnailRenderer {
    private var generator: AVAssetImageGenerator?

    func render(url: URL, maximumPixels: Int) async throws -> CGImage {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        self.generator = generator
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: maximumPixels, height: maximumPixels)
        defer { self.generator = nil }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                generator.generateCGImageAsynchronously(for: CMTime(seconds: 0.2, preferredTimescale: 600)) { image, _, error in
                    if let image { continuation.resume(returning: image) }
                    else { continuation.resume(throwing: error ?? URLError(.cannotDecodeContentData)) }
                }
            }
        } onCancel: {
            Task { await self.cancel() }
        }
    }

    private func cancel() { generator?.cancelAllCGImageGeneration() }
}
