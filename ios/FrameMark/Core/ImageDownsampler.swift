import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Pixel budgets are independent of the display's 1x/2x/3x scale.
enum MediaImagePolicy {
    static let referencePixels = 2_048
    static let optimizerPixels = 1_600
    static let referencePreviewPixels = 192
    static let videoPreviewPixels = 512

    static func fittedSize(width: Double, height: Double, scale: Double = 1, maximumPixels: Int) -> CGSize? {
        guard width.isFinite, height.isFinite, scale.isFinite,
              width > 0, height > 0, scale > 0, maximumPixels > 0 else { return nil }
        let pixelsWide = width * scale, pixelsHigh = height * scale
        guard pixelsWide.isFinite, pixelsHigh.isFinite else { return nil }
        let ratio = min(1, Double(maximumPixels) / max(pixelsWide, pixelsHigh))
        return CGSize(width: max(1, floor(pixelsWide * ratio)), height: max(1, floor(pixelsHigh * ratio)))
    }
}

enum ImageDownsampler {
    static func image(from data: Data, maximumPixels: Int) -> CGImage? {
        guard maximumPixels > 0, maximumPixels <= 8_192,
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maximumPixels,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    static func jpeg(from image: CGImage, quality: Double) -> Data? {
        guard quality.isFinite, (0...1).contains(quality) else { return nil }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }

    static func jpeg(from data: Data, maximumPixels: Int, quality: Double) -> Data? {
        guard let image = image(from: data, maximumPixels: maximumPixels) else { return nil }
        return jpeg(from: image, quality: quality)
    }
}
