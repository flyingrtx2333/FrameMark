import Foundation

/// A local story gift. All story text comes from the author; no events or dates are inferred from images.
enum ChapterOccasion: String, Codable, CaseIterable, Identifiable, Sendable {
    case birthday, graduation, growing
    var id: String { rawValue }
    var name: String { switch self { case .birthday: "生日礼物"; case .graduation: "毕业纪念"; case .growing: "成长一章" } }
    var symbol: String { switch self { case .birthday: "gift"; case .graduation: "graduationcap"; case .growing: "leaf" } }
    var suggestion: String {
        switch self {
        case .birthday: "写给长大一岁的你"
        case .graduation: "把这一程，好好收藏"
        case .growing: "那些慢慢长大的瞬间"
        }
    }
    var openingQuestion: String {
        switch self {
        case .birthday: "这次生日，你最想感谢对方什么？"
        case .graduation: "第一次见面时，你记得什么？"
        case .growing: "这一阶段，你最想留下什么？"
        }
    }
    var memoryQuestion: String {
        switch self {
        case .birthday: "哪件小事，让你一直记到现在？"
        case .graduation: "哪一个共同经历，最舍不得忘记？"
        case .growing: "哪一个具体瞬间，让你发现了变化？"
        }
    }
    var closingQuestion: String { "最后，有哪句话想亲口说？" }
}

enum ChapterPaper: String, Codable, CaseIterable, Identifiable, Sendable {
    case ivory, midnight
    var id: String { rawValue }
    var name: String { self == .ivory ? "暖纸金字" : "夜色信笺" }
}

struct ChapterPhoto: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    let fileName: String
    var caption: String = ""
}

struct ChapterVoice: Codable, Equatable, Sendable {
    let fileName: String
    let duration: Double
}

struct LifeChapter: Codable, Equatable, Identifiable, Sendable {
    var schemaVersion = 1
    let id: UUID
    var revision: Int = 0
    let createdAt: Date
    var updatedAt: Date
    var occasion: ChapterOccasion
    var title = ""
    var recipient = ""
    var author = ""
    var opening = ""
    var memory = ""
    var closing = ""
    var photos: [ChapterPhoto] = []
    var voice: ChapterVoice?
    var paper: ChapterPaper = .ivory
    var targetSeconds = 45

    init(id: UUID = UUID(), occasion: ChapterOccasion, now: Date = .now) {
        self.id = id; self.occasion = occasion; self.createdAt = now; self.updatedAt = now
    }
    var displayTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? occasion.suggestion : title }
    var missingRequirements: [String] {
        var result: [String] = []
        if recipient.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { result.append("写下送给谁") }
        if photos.count < 3 { result.append("选至少 3 张照片") }
        if memory.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { result.append("写下一件具体的回忆") }
        if closing.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { result.append("留一句想说的话") }
        return result
    }
    func validate() throws {
        guard schemaVersion == 1, revision >= 0 else { throw ChapterError.unsupportedVersion }
        guard title.count <= 36, recipient.count <= 24, author.count <= 24,
              opening.count <= 120, memory.count <= 120, closing.count <= 120,
              photos.count <= 12, Set(photos.map(\.id)).count == photos.count,
              [45, 60, 90].contains(targetSeconds) else { throw ChapterError.invalidDraft }
        for photo in photos {
            guard photo.caption.count <= 60, ChapterPaths.isOwnedName(photo.fileName, prefix: "photo-", extensions: ["jpg"]) else {
                throw ChapterError.invalidDraft
            }
        }
        if let voice {
            guard voice.duration.isFinite, (0.1...180).contains(voice.duration),
                  ChapterPaths.isOwnedName(voice.fileName, prefix: "voice-", extensions: ChapterPaths.audioExtensions) else {
                throw ChapterError.invalidDraft
            }
        }
    }
}

enum ChapterError: LocalizedError {
    case invalidDraft, unsupportedVersion, conflict, unsafePath, missingAsset, invalidImage, invalidVoice, exportFailed, busy
    var errorDescription: String? {
        switch self {
        case .invalidDraft: "章节内容不完整或超过限制，请检查文字和素材。"
        case .unsupportedVersion: "章节文件版本无法读取，原文件未改动。"
        case .conflict: "这个章节已在其他窗口修改，请返回后重新打开，避免覆盖。"
        case .unsafePath: "素材路径无效，已停止处理。"
        case .missingAsset: "有素材无法读取，未跳过或替换它，请重新选择素材。"
        case .invalidImage: "这张照片无法读取，或文件超过 40 MB。"
        case .invalidVoice: "请选择不超过 180 秒、25 MB 的有效录音。"
        case .exportFailed: "短片导出未完成，草稿与原素材仍保留。"
        case .busy: "正在处理当前章节，请先完成或取消。"
        }
    }
}

enum ChapterPaths {
    static let audioExtensions: Set<String> = ["m4a", "mp3", "wav", "aac", "aiff", "caf"]
    static func isOwnedName(_ name: String, prefix: String, extensions: Set<String>) -> Bool {
        guard name.hasPrefix(prefix), !name.contains("/"), !name.contains("\\"), !name.contains("\0") else { return false }
        let path = name as NSString
        guard extensions.contains(path.pathExtension.lowercased()) else { return false }
        return UUID(uuidString: String(path.deletingPathExtension.dropFirst(prefix.count))) != nil
    }
}

struct ChapterScene: Identifiable, Equatable, Sendable {
    enum Kind: String, Sendable { case opening, photograph, memory, closing }
    let id: Int
    let kind: Kind
    let heading: String
    let text: String
    let photoFileName: String?
    var duration: Double
}

struct ChapterTimeline: Sendable {
    let scenes: [ChapterScene]
    var duration: Double { scenes.reduce(0) { $0 + $1.duration } }
}

enum ChapterPlanner {
    /// Deterministic structure, not AI-written testimony. Blank answers remain blank.
    static func make(_ draft: LifeChapter) throws -> ChapterTimeline {
        try draft.validate()
        guard draft.missingRequirements.isEmpty else { throw ChapterError.invalidDraft }
        var scenes: [ChapterScene] = []
        func add(_ kind: ChapterScene.Kind, _ heading: String, _ text: String, photo: String? = nil) {
            let minimum = max(kind == .photograph ? 3.0 : 4.0, ceil(Double(text.count + heading.count) / 6) + 1)
            scenes.append(ChapterScene(id: scenes.count, kind: kind, heading: heading, text: text,
                                       photoFileName: photo, duration: minimum))
        }
        add(.opening, draft.displayTitle, draft.opening)
        let split = (draft.photos.count + 1) / 2
        for (index, photo) in draft.photos.enumerated() {
            if index == split { add(.memory, "还记得", draft.memory) }
            add(.photograph, "", photo.caption, photo: photo.fileName)
        }
        add(.closing, "想对你说", draft.closing)
        let minimum = scenes.reduce(0) { $0 + $1.duration }
        let total = max(Double(draft.targetSeconds), minimum, ceil(draft.voice?.duration ?? 0))
        let extra = (total - minimum) / Double(draft.photos.count)
        for index in scenes.indices where scenes[index].kind == .photograph { scenes[index].duration += extra }
        return ChapterTimeline(scenes: scenes)
    }
}
