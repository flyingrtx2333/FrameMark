import CryptoKit
import Foundation

/// Local replacements invalidate by metadata, remote URLs expire in five-minute buckets.
enum ThumbnailIdentity {
    static func key(url: URL, maximumPixels: Int, now: Date = .now) throws -> String {
        guard (1...2_048).contains(maximumPixels) else { throw URLError(.badURL) }
        var fingerprint: String
        if url.isFileURL {
            let canonical = url.resolvingSymlinksInPath().standardizedFileURL
            let values = try canonical.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey, .creationDateKey, .isRegularFileKey])
            guard values.isRegularFile == true else { throw URLError(.fileDoesNotExist) }
            fingerprint = "\(canonical.path)|\(values.fileSize ?? -1)|\(values.contentModificationDate?.timeIntervalSince1970 ?? 0)|\(values.creationDate?.timeIntervalSince1970 ?? 0)"
        } else {
            guard ["https", "http"].contains(url.scheme?.lowercased() ?? "") else { throw URLError(.unsupportedURL) }
            fingerprint = "\(url.absoluteString)|\(Int(now.timeIntervalSince1970 / 300))"
        }
        let value = "v2|\(maximumPixels)|\(fingerprint)"
        return SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}
