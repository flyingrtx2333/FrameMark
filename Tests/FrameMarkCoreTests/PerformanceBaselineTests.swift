import CoreGraphics
import Foundation
import Testing
@testable import FrameMarkCore

private func milliseconds(_ duration: Duration) -> Double {
    Double(duration.components.seconds) * 1000 + Double(duration.components.attoseconds) / 1e15
}

private func distribution(_ samples: [Double]) -> [String: Any] {
    let values = samples.sorted()
    return ["samples_ms": samples, "p50_ms": values[values.count / 2],
            "p95_ms": values[min(values.count - 1, Int(ceil(Double(values.count) * 0.95)) - 1)],
            "sample_count": values.count]
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FRAMEMARK_BASELINE_OUTPUT"] != nil))
func capturePerformanceBaseline() async throws {
    let output = try #require(ProcessInfo.processInfo.environment["FRAMEMARK_BASELINE_OUTPUT"])
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-baseline-\(UUID())")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let projects = (0..<10).map { _ in UUID() }
    var rows: [[String: Any]] = []
    let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601
    for count in [100, 500, 1000] {
        let directory = root.appendingPathComponent("history-\(count)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let records = (0..<count).map { index in
            GenerationHistoryRecord(id: UUID(), createdAt: Date(timeIntervalSince1970: Double(1_700_000_000 + index)),
                prompt: String(repeating: "A reproducible local history fixture. ", count: 12), durationSeconds: 5,
                aspectRatio: "9:16", megapixels: 0.3, referenceMode: "match", useLightningLoRA: false,
                taskID: "task-\(index)", projectID: projects[index % 10], remoteVideoURL: URL(string: "https://example.invalid/video.mp4")!)
        }
        try encoder.encode(records).write(to: directory.appendingPathComponent("generation-history.json"))
        var cold: [Double] = [], warm: [Double] = []
        for _ in 0..<20 {
            let repository = HistoryRepository(directory: directory)
            var start = ContinuousClock.now
            let snapshot = try await repository.snapshot()
            cold.append(milliseconds(start.duration(to: .now)))
            #expect(snapshot.records.count == count)
            start = .now
            var observed = 0
            for _ in 0..<100 {
                observed += try await repository.snapshot().recordsByProject[projects[0]]?.count ?? 0
            }
            warm.append(milliseconds(start.duration(to: .now)) / 100)
            #expect(observed == count * 10)
        }
        rows.append(["records": count, "repository_cold_load": distribution(cold), "cached_snapshot_lookup": distribution(warm)])
    }
    let context = try #require(CGContext(data: nil, width: 3200, height: 1600, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    for index in 0..<100 {
        context.setFillColor(gray: Double(index) / 100, alpha: 1)
        context.fill(CGRect(x: index * 32, y: 0, width: 32, height: 1600))
    }
    let image = try #require(context.makeImage())
    let jpeg = try #require(ImageDownsampler.jpeg(from: image, quality: 0.9))
    var imageRows: [[String: Any]] = []
    for pixels in [192, 512, 1600, 2048] {
        var samples: [Double] = []
        for _ in 0..<20 {
            let start = ContinuousClock.now
            let result = autoreleasepool { ImageDownsampler.jpeg(from: jpeg, maximumPixels: pixels, quality: 0.8) }
            samples.append(milliseconds(start.duration(to: .now)))
            #expect(result != nil)
        }
        imageRows.append(["maximum_pixels": pixels, "decode_resize_encode": distribution(samples)])
    }
    // Seed a real JPEG cache entry. This measures lookup/decoding/cache, NOT video frame extraction.
    let source = root.appendingPathComponent("source.mp4")
    try Data("metadata-only fixture; not decoded".utf8).write(to: source)
    let key = try ThumbnailIdentity.key(url: source, maximumPixels: 512)
    let cacheDirectory = root.appendingPathComponent("thumbnails")
    try FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
    let preview = try #require(ImageDownsampler.jpeg(from: jpeg, maximumPixels: 512, quality: 0.8))
    try preview.write(to: cacheDirectory.appendingPathComponent(key + ".jpg"))
    let cache = VideoThumbnailCache(directory: cacheDirectory, renderer: { _, _ in throw URLError(.unsupportedURL) })
    _ = try await cache.image(for: source)
    var hits: [Double] = []
    for _ in 0..<200 {
        let start = ContinuousClock.now
        _ = try await cache.image(for: source)
        hits.append(milliseconds(start.duration(to: .now)))
    }
    #expect(await cache.statistics().memoryHits == 200)
    #expect(await cache.statistics().generatedImages == 0)
    let report: [String: Any] = [
        "scope": "macOS offline component baseline; not iOS UI, network, video decoding or power measurements",
        "repository_cold_definition": "new repository instance; OS file cache is not cleared",
        "configuration": _isDebugAssertConfiguration() ? "debug" : "release",
        "os": ProcessInfo.processInfo.operatingSystemVersionString,
        "cpu_count": ProcessInfo.processInfo.activeProcessorCount,
        "fixture": "10 projects; deterministic 444-character prompts; synthetic 3200x1600 JPEG",
        "history": rows, "images": imageRows, "thumbnail_memory_hit": distribution(hits)
    ]
    let target = URL(fileURLWithPath: output)
    try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: target, options: .atomic)
}
