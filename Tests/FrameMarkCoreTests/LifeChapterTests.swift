import AVFoundation
import CoreGraphics
import Foundation
import Testing
@testable import FrameMarkCore

private struct ChapterFixture {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("framemark-chapter-test-\(UUID())")
    var repository: ChapterRepository { ChapterRepository(root: root) }
    func cleanup() { try? FileManager.default.removeItem(at: root) }
    func image(_ index: Int = 0) throws -> Data {
        let context = try #require(CGContext(data: nil, width: 600, height: 400, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(CGColor(gray: CGFloat(index + 2) / 6, alpha: 1)); context.fill(CGRect(x: 0, y: 0, width: 600, height: 400))
        context.setFillColor(CGColor(red: 0.15, green: 0.4, blue: 0.5, alpha: 1))
        context.fill(CGRect(x: 40, y: 250, width: 200, height: 110))
        let image = try #require(context.makeImage())
        return try #require(ImageDownsampler.jpeg(from: image, quality: 0.9))
    }
    func draft() async throws -> LifeChapter {
        let repo = repository
        var draft = try await repo.create(occasion: .graduation)
        draft.title = "写给这一程的我们"; draft.recipient = "测试收件人"; draft.author = "示例作者"
        draft.opening = "以下是测试文字，不是真实人物经历。"
        draft.memory = "示例：那次下雨，我们一起把书护在外套下面。"
        draft.closing = "愿下一程，也能遇到认真生活的自己。"
        for index in 0..<3 {
            var photo = try await repo.importPhoto(image(index), id: draft.id)
            photo.caption = "合成测试素材 \(index + 1)，不是真实照片。"
            draft.photos.append(photo)
        }
        return try await repo.save(draft, expectedRevision: 0)
    }
}

@Suite(.serialized)
struct LifeChapterTests {
@Test func chapterPlanUsesOnlyAuthorTextAndKeepsPhotoOrder() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let draft = try await fixture.draft()
    let plan = try ChapterPlanner.make(draft)
    #expect(plan.scenes.first?.kind == .opening && plan.scenes.last?.kind == .closing)
    #expect(plan.scenes.filter { $0.kind == .memory }.map(\.text) == [draft.memory])
    #expect(plan.scenes.filter { $0.kind == .photograph }.compactMap(\.photoFileName) == draft.photos.map(\.fileName))
    #expect(plan.scenes.filter { $0.kind == .photograph }.map(\.text) == draft.photos.map(\.caption))
    #expect(plan.scenes.last?.text == draft.closing)
    #expect(plan.duration >= 45)
}

@Test func chapterPlannerDoesNotInventMissingAnswersOrDates() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    var draft = try await fixture.draft()
    draft.opening = ""; draft.photos[0].caption = ""
    let plan = try ChapterPlanner.make(draft)
    #expect(plan.scenes.first?.text == "")
    #expect(plan.scenes.first { $0.kind == .photograph }?.text == "")
    draft.memory = " "
    #expect(throws: ChapterError.self) { try ChapterPlanner.make(draft) }
}

@Test func chapterPlanPreservesFullNarrationAndLongText() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    var draft = try await fixture.draft()
    draft.voice = ChapterVoice(fileName: "voice-\(UUID()).m4a", duration: 175.5)
    draft.memory = String(repeating: "这是一句由作者提供的回忆。", count: 8)
    let plan = try ChapterPlanner.make(draft)
    #expect(plan.duration >= 176)
    #expect(plan.scenes.first { $0.kind == .memory }!.text == draft.memory)
    let scene = try #require(plan.scenes.first { $0.kind == .memory })
    #expect(try ChapterFramePainter.render(scene: scene, draft: draft, photograph: nil).width == 720)
}

@Test func chapterRepositoryRetainsDraftAndRejectsStaleWriter() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository
    var original = try await fixture.draft()
    var stale = original
    original.closing = "第一窗口保存的内容"
    let saved = try await repo.save(original, expectedRevision: original.revision)
    stale.closing = "不能覆盖"
    await #expect(throws: ChapterError.self) { try await repo.save(stale, expectedRevision: stale.revision) }
    #expect(try await repo.load(original.id) == saved)
    #expect(try await repo.list().chapters.count == 1)
}

@Test func chapterRepositoryDoesNotSilentlyReplaceCorruptDraft() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository, original = try await fixture.draft()
    let url = fixture.root.appendingPathComponent(original.id.uuidString).appendingPathComponent("chapter.json")
    let broken = Data("{bad".utf8); try broken.write(to: url)
    let list = try await repo.list()
    #expect(list.chapters.isEmpty && list.unreadableCount == 1)
    await #expect(throws: (any Error).self) { try await repo.save(original, expectedRevision: original.revision) }
    #expect(try Data(contentsOf: url) == broken)
}

@Test func chapterRejectsUnsafePathsAndInvalidMedia() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository
    var draft = try await repo.create(occasion: .birthday)
    await #expect(throws: ChapterError.self) { try await repo.importPhoto(Data("bad".utf8), id: draft.id) }
    await #expect(throws: (any Error).self) { try await repo.importVoice(Data("bad".utf8), extension: "wav", id: draft.id) }
    draft.photos = [ChapterPhoto(id: UUID(), fileName: "../outside.jpg")]
    #expect(throws: ChapterError.self) { try draft.validate() }
    #expect(try await repo.list().chapters.count == 1)
}

@Test func chapterExportReallyProducesPlayablePortraitMP4() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository, draft = try await fixture.draft()
    let assets = try await repo.assetDirectory(id: draft.id), output = try await repo.newExportURL(id: draft.id)
    let seconds = try await ChapterMovieRenderer().export(draft: draft, assets: assets, destination: output)
    let movie = AVURLAsset(url: output)
    let tracks = try await movie.loadTracks(withMediaType: .video)
    let track = try #require(tracks.first)
    #expect(try await track.load(.naturalSize) == CGSize(width: 720, height: 1280))
    #expect(try await movie.load(.duration).seconds >= 45)
    #expect(try await movie.loadTracks(withMediaType: .audio).isEmpty)
    let generator = AVAssetImageGenerator(asset: movie)
    let first = try await generator.image(at: CMTime(seconds: 1, preferredTimescale: 600))
    #expect(first.image.width == 720)
    try await repo.recordExport(ChapterExportReceipt(revision: draft.revision, fileName: output.lastPathComponent, duration: seconds), id: draft.id)
    #expect(try await repo.currentExport(id: draft.id) == output)
    if let evidence = ProcessInfo.processInfo.environment["FRAMEMARK_CHAPTER_EVIDENCE"] {
        let folder = URL(fileURLWithPath: evidence)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try #require(ImageDownsampler.jpeg(from: first.image, quality: 0.9)).write(to: folder.appendingPathComponent("export-first-frame.jpg"))
        let plan = try ChapterPlanner.make(draft)
        let memory = try #require(plan.scenes.first { $0.kind == .memory })
        let picture = try ChapterFramePainter.render(scene: memory, draft: draft, photograph: nil)
        try #require(ImageDownsampler.jpeg(from: picture, quality: 0.9)).write(to: folder.appendingPathComponent("memory-card.jpg"))
        let copy = folder.appendingPathComponent("chapter-demo-\(UUID()).mp4")
        try FileManager.default.copyItem(at: output, to: copy)
    }
}

@Test func chapterExportAddsImportedVoiceTrackWithoutReplacingIt() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository
    var draft = try await fixture.draft()
    var wav = Data()
    func word<T: FixedWidthInteger>(_ value: T) { var little = value.littleEndian; withUnsafeBytes(of: &little) { wav.append(contentsOf: $0) } }
    let samples = 8000
    wav.append(contentsOf: "RIFF".utf8); word(UInt32(36 + samples * 2)); wav.append(contentsOf: "WAVEfmt ".utf8)
    word(UInt32(16)); word(UInt16(1)); word(UInt16(1)); word(UInt32(8000)); word(UInt32(16000)); word(UInt16(2)); word(UInt16(16))
    wav.append(contentsOf: "data".utf8); word(UInt32(samples * 2))
    for index in 0..<samples { word(Int16(sin(Double(index) * 2 * .pi * 440 / 8000) * 3000)) }
    draft.voice = try await repo.importVoice(wav, extension: "wav", id: draft.id)
    draft = try await repo.save(draft, expectedRevision: draft.revision)
    let assets = try await repo.assetDirectory(id: draft.id), output = try await repo.newExportURL(id: draft.id)
    _ = try await ChapterMovieRenderer().export(draft: draft, assets: assets, destination: output, width: 320, height: 568, framesPerSecond: 2)
    let movie = AVURLAsset(url: output)
    #expect(try await movie.loadTracks(withMediaType: .audio).count == 1)
    let voice = try #require(draft.voice)
    let audio = try await repo.assetURL(voice.fileName, id: draft.id)
    #expect(try Data(contentsOf: audio) == wav)
}

@Test func chapterEditInvalidatesExportAndKeepsPreviousMovie() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository
    var draft = try await fixture.draft()
    let output = try await repo.newExportURL(id: draft.id)
    try Data("fixture, receipt semantics only".utf8).write(to: output)
    try await repo.recordExport(ChapterExportReceipt(revision: draft.revision, fileName: output.lastPathComponent, duration: 45), id: draft.id)
    draft.closing = "新的落款"
    _ = try await repo.save(draft, expectedRevision: draft.revision)
    #expect(try await repo.currentExport(id: draft.id) == nil)
    #expect(FileManager.default.fileExists(atPath: output.path))
}

@Test func chapterMissingPhotoFailsExportWithoutDestroyingDraft() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository, draft = try await fixture.draft()
    let assets = try await repo.assetDirectory(id: draft.id), output = try await repo.newExportURL(id: draft.id)
    try FileManager.default.removeItem(at: assets.appendingPathComponent(draft.photos[0].fileName))
    await #expect(throws: (any Error).self) {
        _ = try await ChapterMovieRenderer().export(draft: draft, assets: assets, destination: output, width: 320, height: 568, framesPerSecond: 2)
    }
    #expect(!FileManager.default.fileExists(atPath: output.path))
    #expect(try await repo.load(draft.id) == draft)
    #expect(try FileManager.default.contentsOfDirectory(atPath: assets.path).allSatisfy { !$0.hasPrefix(".render-") })
}

private actor ChapterExportGate {
    var entered = false
    func pause() async {
        entered = true
        while !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
    }
}

@Test func chapterCanceledExportDoesNotLeaveAPartialMovie() async throws {
    let fixture = ChapterFixture(); defer { fixture.cleanup() }
    let repo = fixture.repository, draft = try await fixture.draft()
    let assets = try await repo.assetDirectory(id: draft.id), output = try await repo.newExportURL(id: draft.id)
    let gate = ChapterExportGate()
    let task = Task {
        try await ChapterMovieRenderer().export(draft: draft, assets: assets, destination: output,
                                               width: 320, height: 568, framesPerSecond: 2) { _ in await gate.pause() }
    }
    let deadline = ContinuousClock.now.advanced(by: .seconds(10))
    while !(await gate.entered), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
    let actuallyStarted = await gate.entered
    task.cancel()
    await #expect(throws: CancellationError.self) { _ = try await task.value }
    #expect(actuallyStarted)
    #expect(!FileManager.default.fileExists(atPath: output.path))
    #expect(try await repo.load(draft.id) == draft)
    #expect(try FileManager.default.contentsOfDirectory(atPath: assets.path).allSatisfy { !$0.hasPrefix(".render-") })
}
}
