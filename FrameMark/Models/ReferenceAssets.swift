import SwiftUI

struct SelectedReferenceImage: Identifiable {
    let id = UUID()
    let data: Data
    let image: Image
}

struct SelectedReferenceAudio: Identifiable {
    let id = UUID()
    let data: Data
    let fileName: String
    let fileExtension: String
    let contentType: String
}
