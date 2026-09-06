import SwiftUI
import UIKit

struct SelectedReferenceImage: Identifiable {
    let id: UUID
    let data: Data
    let image: Image

    init(id: UUID = UUID(), data: Data, image: Image) {
        self.id = id
        self.data = data
        self.image = image
    }
}

struct ProcessedReferenceImage: Sendable {
    let jpegData: Data
    let thumbnailData: Data
}

enum ReferenceImageProcessor {
    static func process(data: Data) -> ProcessedReferenceImage? {
        autoreleasepool {
            guard let jpegData = ImageDownsampler.jpeg(from: data, maximumPixels: MediaImagePolicy.referencePixels, quality: 0.9),
                  let thumbnail = thumbnailData(from: data) else { return nil }
            return ProcessedReferenceImage(jpegData: jpegData, thumbnailData: thumbnail)
        }
    }

    static func process(image: UIImage) -> ProcessedReferenceImage? {
        autoreleasepool {
            guard let upload = scaled(image, maximumPixelSize: MediaImagePolicy.referencePixels),
                  let display = scaled(image, maximumPixelSize: MediaImagePolicy.referencePreviewPixels),
                  let jpegData = upload.jpegData(compressionQuality: 0.9),
                  let thumbnailData = display.jpegData(compressionQuality: 0.82) else { return nil }
            return ProcessedReferenceImage(jpegData: jpegData, thumbnailData: thumbnailData)
        }
    }

    static func jpegData(from data: Data, maximumPixelSize: Int, quality: CGFloat) -> Data? {
        ImageDownsampler.jpeg(from: data, maximumPixels: maximumPixelSize, quality: Double(quality))
    }

    static func thumbnailData(from data: Data) -> Data? {
        ImageDownsampler.jpeg(from: data, maximumPixels: MediaImagePolicy.referencePreviewPixels, quality: 0.82)
    }

    private static func scaled(_ image: UIImage, maximumPixelSize: Int) -> UIImage? {
        guard let size = MediaImagePolicy.fittedSize(width: image.size.width, height: image.size.height,
                                                     scale: image.scale, maximumPixels: maximumPixelSize) else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }
}

// Preserve the previous audio manifest contract; the current UI has no audio import entry.
struct SelectedReferenceAudio: Identifiable {
    let id: UUID
    let data: Data
    let fileName: String
    let fileExtension: String
    let contentType: String
}
