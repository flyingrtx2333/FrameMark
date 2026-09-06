import CoreGraphics
import Foundation
import Testing
@testable import FrameMarkCore

private actor Gate {
    private var opened = false
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func wait() async {
        if opened { return }
        await withCheckedContinuation { waiting.append($0) }
    }
    func open() {
        opened = true
        let values = waiting; waiting = []
        for value in values { value.resume() }
    }
}

private actor Counter {
    var count = 0
    func increment() { count += 1 }
}

private func until(_ predicate: () async -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by: .seconds(5))
    while !(await predicate()) {
        guard ContinuousClock.now < deadline else { throw CocoaError(.userCancelled) }
        try await Task.sleep(for: .milliseconds(1))
    }
}

@Test func thumbnailConsumersShareOneWorker() async throws {
    let queue = CoalescingWorkQueue<Int>(limit: 3)
    let gate = Gate(), counter = Counter()
    let tasks = (0..<24).map { _ in Task {
        try await queue.value(for: "same") { await counter.increment(); await gate.wait(); return 7 }
    } }
    do { try await until { await queue.statistics().consumers == 24 } }
    catch { await gate.open(); throw error }
    #expect(await queue.statistics().running == 1)
    await gate.open()
    for task in tasks { #expect(try await task.value == 7) }
    #expect(await counter.count == 1)
}

@Test func cancellingOneThumbnailConsumerPreservesOthers() async throws {
    let queue = CoalescingWorkQueue<Int>(limit: 1), gate = Gate()
    let first = Task { try await queue.value(for: "same") { await gate.wait(); return 8 } }
    let second = Task { try await queue.value(for: "same") { await gate.wait(); return 8 } }
    do { try await until { await queue.statistics().consumers == 2 } }
    catch { await gate.open(); throw error }
    first.cancel()
    do { _ = try await first.value; Issue.record("Cancelled consumer returned a result") }
    catch { #expect(error is CancellationError) }
    #expect(await queue.statistics().running == 1)
    await gate.open()
    #expect(try await second.value == 8)
}

@Test func cancelledQueuedThumbnailNeverStarts() async throws {
    let queue = CoalescingWorkQueue<Int>(limit: 1), gate = Gate(), counter = Counter()
    let first = Task { try await queue.value(for: "running") { await gate.wait(); return 1 } }
    do { try await until { await queue.statistics().running == 1 } }
    catch { await gate.open(); throw error }
    let waiting = Task { try await queue.value(for: "waiting") { await counter.increment(); return 2 } }
    do { try await until { await queue.statistics().queued == 1 } }
    catch { await gate.open(); throw error }
    waiting.cancel()
    do { _ = try await waiting.value; Issue.record("Cancelled queued request completed") }
    catch { #expect(error is CancellationError) }
    await gate.open()
    _ = try await first.value
    #expect(await counter.count == 0)
    #expect(await queue.statistics().queued == 0)
}

@Test func lastCancellationReleasesWorkerAndAllowsSameKeyAgain() async throws {
    let queue = CoalescingWorkQueue<Int>(limit: 1)
    let first = Task { try await queue.value(for: "same") { try await Task.sleep(for: .seconds(30)); return 0 } }
    try await until { await queue.statistics().running == 1 }
    first.cancel()
    do { _ = try await first.value; Issue.record("Cancelled running request completed") }
    catch { #expect(error is CancellationError) }
    let value = try await queue.value(for: "same") { 9 }
    #expect(value == 9)
    #expect(await queue.statistics().running == 0)
}

@Test func thumbnailWorkStaysWithinThreeSlots() async throws {
    let queue = CoalescingWorkQueue<Int>(limit: 3), gate = Gate()
    let tasks = (0..<24).map { index in Task {
        try await queue.value(for: "\(index)") { await gate.wait(); return index }
    } }
    do { try await until { await queue.statistics().consumers == 24 } }
    catch { await gate.open(); throw error }
    #expect(await queue.statistics().running == 3)
    #expect(await queue.statistics().queued == 21)
    await gate.open()
    for (index, task) in tasks.enumerated() { #expect(try await task.value == index) }
    #expect(await queue.statistics().running == 0)
}

@Test func pixelFittingIsIndependentOfDisplayScale() {
    for scale in [1.0, 2.0, 3.0] {
        let size = MediaImagePolicy.fittedSize(width: 3000 / scale, height: 1500 / scale, scale: scale, maximumPixels: 1600)
        #expect(size == CGSize(width: 1600, height: 800))
    }
    #expect(MediaImagePolicy.fittedSize(width: 100, height: 50, scale: 3, maximumPixels: 1600) == CGSize(width: 300, height: 150))
    #expect(MediaImagePolicy.fittedSize(width: .nan, height: 1, maximumPixels: 1600) == nil)
    #expect(MediaImagePolicy.fittedSize(width: 1, height: 1, maximumPixels: 0) == nil)
}

@Test func realJPEGDownsamplingRespectsAllPixelBudgets() throws {
    let context = try #require(CGContext(data: nil, width: 3200, height: 1600, bitsPerComponent: 8,
        bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    let original = try #require(context.makeImage())
    let jpeg = try #require(ImageDownsampler.jpeg(from: original, quality: 0.9))
    for pixels in [192, 512, 1600, 2048] {
        let data = try #require(ImageDownsampler.jpeg(from: jpeg, maximumPixels: pixels, quality: 0.8))
        let image = try #require(ImageDownsampler.image(from: data, maximumPixels: pixels))
        #expect(image.width == pixels)
        #expect(image.height == pixels / 2)
    }
    #expect(ImageDownsampler.image(from: Data("broken".utf8), maximumPixels: 512) == nil)
}

@Test func thumbnailKeyInvalidatesOnReplacementAndRemoteExpiry() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-key-test-\(UUID()).mp4")
    defer { try? FileManager.default.removeItem(at: file) }
    try Data([1, 2, 3]).write(to: file)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1000)], ofItemAtPath: file.path)
    let first = try ThumbnailIdentity.key(url: file, maximumPixels: 512)
    #expect(try ThumbnailIdentity.key(url: file, maximumPixels: 512) == first)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 2000)], ofItemAtPath: file.path)
    #expect(try ThumbnailIdentity.key(url: file, maximumPixels: 512) != first)
    let remote = URL(string: "https://example.invalid/video.mp4")!
    let now = Date(timeIntervalSince1970: 600)
    #expect(try ThumbnailIdentity.key(url: remote, maximumPixels: 512, now: now) != ThumbnailIdentity.key(url: remote, maximumPixels: 512, now: now.addingTimeInterval(301)))
    #expect(throws: (any Error).self) { try ThumbnailIdentity.key(url: file, maximumPixels: 0) }
}
