import CoreGraphics
import CoreText
import Foundation

/// The same painter is used for storyboard previews and movie frames, including actual text layout.
enum ChapterFramePainter {
    static func render(scene: ChapterScene, draft: LifeChapter, photograph: CGImage?, width: Int = 720, height: Int = 1280) throws -> CGImage {
        guard width > 0, height > 0,
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
            throw ChapterError.exportFailed
        }
        context.scaleBy(x: CGFloat(width) / 720, y: CGFloat(height) / 1280)
        let dark = draft.paper == .midnight
        let background = color(dark ? 0x17242C : 0xFCF7ED)
        let ink = color(dark ? 0xF7EEDD : 0x302A24)
        let gold = color(dark ? 0xDEC087 : 0x947039)
        context.setFillColor(background); context.fill(CGRect(x: 0, y: 0, width: 720, height: 1280))
        context.setStrokeColor(gold.copy(alpha: 0.35)!); context.setLineWidth(1)
        context.stroke(CGRect(x: 28, y: 28, width: 664, height: 1224))
        try text("帧章  /  人生章节", rect: topRect(62, 62, 596, 38), size: 18, color: gold, context: context)
        context.move(to: CGPoint(x: 62, y: 1160)); context.addLine(to: CGPoint(x: 658, y: 1160)); context.strokePath()

        switch scene.kind {
        case .photograph:
            guard let photograph else { throw ChapterError.missingAsset }
            let mat = topRect(52, 160, 616, 790)
            context.setFillColor(color(dark ? 0x22343D : 0xFFFFFF)); context.fill(mat)
            let area = mat.insetBy(dx: 12, dy: 12)
            let scale = min(area.width / CGFloat(photograph.width), area.height / CGFloat(photograph.height))
            let photoRect = CGRect(x: area.midX - CGFloat(photograph.width) * scale / 2,
                                   y: area.midY - CGFloat(photograph.height) * scale / 2,
                                   width: CGFloat(photograph.width) * scale, height: CGFloat(photograph.height) * scale)
            context.interpolationQuality = .high
            context.draw(photograph, in: photoRect)
            try text(scene.text, rect: topRect(72, 992, 576, 190), size: 30, color: ink, context: context)
        case .opening:
            try text("送给 " + draft.recipient, rect: topRect(76, 204, 568, 92), size: 26, color: gold, context: context)
            try text(scene.heading, rect: topRect(76, 330, 568, 250), size: 48, color: ink, context: context)
            try text(scene.text, rect: topRect(86, 630, 548, 390), size: 32, color: ink, context: context)
        case .memory, .closing:
            try text(scene.heading, rect: topRect(86, 236, 548, 130), size: 44, color: gold, context: context)
            try text(scene.text, rect: topRect(86, 426, 548, 550), size: 36, color: ink, context: context)
            if scene.kind == .closing, !draft.author.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                try text("—— " + draft.author, rect: topRect(86, 1040, 548, 100), size: 28, color: gold, context: context)
            }
        }
        guard let image = context.makeImage() else { throw ChapterError.exportFailed }
        return image
    }

    private static func topRect(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
        CGRect(x: x, y: 1280 - y - height, width: width, height: height)
    }
    static func color(_ hex: UInt) -> CGColor {
        CGColor(red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255,
                blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
    private static func text(_ value: String, rect: CGRect, size: CGFloat, color: CGColor, context: CGContext) throws {
        guard !value.isEmpty else { return }
        var alignment = CTTextAlignment.center
        let paragraph = withUnsafePointer(to: &alignment) { pointer in
            var setting = CTParagraphStyleSetting(spec: .alignment, valueSize: MemoryLayout<CTTextAlignment>.size, value: pointer)
            return CTParagraphStyleCreate(&setting, 1)
        }
        var fontSize = size
        // Never silently truncate a user's sentence. Reduce the font until every glyph fits.
        while fontSize >= 18 {
            let font = CTFontCreateWithName("PingFangSC-Regular" as CFString, fontSize, nil)
            let string = NSAttributedString(string: value, attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): color,
                NSAttributedString.Key(kCTParagraphStyleAttributeName as String): paragraph
            ])
            let setter = CTFramesetterCreateWithAttributedString(string)
            let frame = CTFramesetterCreateFrame(setter, CFRange(location: 0, length: string.length), CGPath(rect: rect, transform: nil), nil)
            let visible = CTFrameGetVisibleStringRange(frame)
            if visible.length == string.length {
                context.saveGState(); context.textMatrix = .identity; CTFrameDraw(frame, context); context.restoreGState()
                return
            }
            fontSize -= 2
        }
        throw ChapterError.invalidDraft
    }
}
