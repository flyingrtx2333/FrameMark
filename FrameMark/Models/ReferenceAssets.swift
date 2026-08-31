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
        guard let uiImage = UIImage(data: data) else { return nil }
        self.init(id: id, data: data, image: Image(uiImage: uiImage))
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
