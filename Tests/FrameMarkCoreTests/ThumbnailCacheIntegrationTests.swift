import CoreGraphics
import Foundation
import Testing
@testable import FrameMarkCore

private actor CacheGate {
    var started = 0
    private var open = false
    func wait() async throws {
        started += 1
        while !open { try await Task.sleep(for: .milliseconds(1)) }
    }
    func release() { open = true }
}

private actor CacheResult { var completed = false; func mark() { completed = true } }

private func cacheTestImage() throws -> CGImage {
    let context = try #require(CGContext(data: nil, width: 64, height: 32, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    return try #require(context.makeImage())
}

@Test func hotThumbnailDoesNotQueueBehindThreeBlockedDecoders() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-hot-cache-test-\(UUID())")
    defer { try? FileManager.default.removeItem(at: root) }
    let gate = CacheGate(), result = CacheResult()
    let image = try cacheTestImage()
    let cache = VideoThumbnailCache(directory: root, renderer: { url, _ in
        if url.lastPathComponent != "warm.mp4" { try await gate.wait() }
        return image
    })
    let warmURL = URL(string: "https://example.invalid/warm.mp4")!
    _ = try await cache.image(for: warmURL)
    let cold = (0..<3).map { index in Task {
        try await cache.image(for: URL(string: "https://example.invalid/cold-\(index).mp4")!)
    } }
    let startDeadline = ContinuousClock.now.advanced(by: .seconds(5))
    while await gate.started < 3, ContinuousClock.now < startDeadline { try await Task.sleep(for: .milliseconds(1)) }
    #expect(await gate.started == 3)
    let hot = Task { _ = try await cache.image(for: warmURL); await result.mark() }
    let deadline = ContinuousClock.now.advanced(by: .seconds(1))
    while !(await result.completed), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(1)) }
    // Check before releasing the decoders. A regression fails rather than hanging the test runner.
    let completedBeforeRelease = await result.completed
    await gate.release()
    _ = try await hot.value
    for task in cold { _ = try await task.value }
    #expect(completedBeforeRelease)
    #expect(await cache.statistics().memoryHits >= 1)
    #expect(await cache.statistics().generatedImages == 4)
}

@Test func diskThumbnailCanReloadWithoutCallingVideoDecoder() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-disk-cache-test-\(UUID())")
    defer { try? FileManager.default.removeItem(at: root) }
    let image = try cacheTestImage()
    let first = VideoThumbnailCache(directory: root, renderer: { _, _ in image })
    let url = URL(string: "https://example.invalid/persistent.mp4")!
    _ = try await first.image(for: url)
    let reopened = VideoThumbnailCache(directory: root, renderer: { _, _ in throw URLError(.cannotConnectToHost) })
    let restored = try await reopened.image(for: url)
    #expect(restored.width == image.width)
    #expect(await reopened.statistics().generatedImages == 0)
}

@Test func corruptedThumbnailIsRebuiltAndSourceIsNotTouched() async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-bad-cache-test-\(UUID())")
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let url = URL(string: "https://example.invalid/corrupt.mp4")!
    let key = try ThumbnailIdentity.key(url: url, maximumPixels: 512)
    try Data("bad jpeg".utf8).write(to: root.appendingPathComponent(key + ".jpg"))
    let image = try cacheTestImage()
    let cache = VideoThumbnailCache(directory: root, renderer: { _, _ in image })
    _ = try await cache.image(for: url)
    #expect(await cache.statistics().generatedImages == 1)
    #expect(ImageDownsampler.image(from: try Data(contentsOf: root.appendingPathComponent(key + ".jpg")), maximumPixels: 512) != nil)
}
