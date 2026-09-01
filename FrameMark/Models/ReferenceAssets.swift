import ImageIO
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

    init?(id: UUID = UUID(), data: Data) {
        guard let thumbnailData = ReferenceImageProcessor.thumbnailData(from: data),
              let uiImage = UIImage(data: thumbnailData)
        else { return nil }
        self.init(id: id, data: data, image: Image(uiImage: uiImage))
    }
}

struct ProcessedReferenceImage: Sendable {
    let jpegData: Data
    let thumbnailData: Data
}

enum ReferenceImageProcessor {
    static func process(data: Data) -> ProcessedReferenceImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let uploadImage = thumbnail(from: source, maximumPixelSize: 2_048),
              let displayImage = thumbnail(from: source, maximumPixelSize: 192),
              let jpegData = UIImage(cgImage: uploadImage).jpegData(compressionQuality: 0.9),
              let thumbnailData = UIImage(cgImage: displayImage).jpegData(compressionQuality: 0.82)
        else { return nil }
        return ProcessedReferenceImage(jpegData: jpegData, thumbnailData: thumbnailData)
    }

    static func process(image: UIImage) -> ProcessedReferenceImage? {
        guard let uploadImage = scaled(image, maximumPixelSize: 2_048),
              let displayImage = scaled(image, maximumPixelSize: 192),
              let jpegData = uploadImage.jpegData(compressionQuality: 0.9),
              let thumbnailData = displayImage.jpegData(compressionQuality: 0.82)
        else { return nil }
        return ProcessedReferenceImage(jpegData: jpegData, thumbnailData: thumbnailData)
    }

    static func thumbnailData(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = thumbnail(from: source, maximumPixelSize: 192)
        else { return nil }
        return UIImage(cgImage: image).jpegData(compressionQuality: 0.82)
    }

    private static func thumbnail(from source: CGImageSource, maximumPixelSize: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maximumPixelSize,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    private static func scaled(_ image: UIImage, maximumPixelSize: CGFloat) -> UIImage? {
        let largestDimension = max(image.size.width, image.size.height)
        guard largestDimension > 0 else { return nil }
        let scale = min(1, maximumPixelSize / largestDimension)
        let size = CGSize(
            width: max(1, floor(image.size.width * scale)),
            height: max(1, floor(image.size.height * scale))
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }
}

struct SelectedReferenceAudio: Identifiable {
    let id: UUID
    let data: Data
    let fileName: String
    let fileExtension: String
    let contentType: String

    init(
        id: UUID = UUID(),
        data: Data,
        fileName: String,
        fileExtension: String,
        contentType: String
    ) {
        self.id = id
        self.data = data
        self.fileName = fileName
        self.fileExtension = fileExtension
        self.contentType = contentType
    }
}
