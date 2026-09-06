import Foundation
import UIKit

struct PromptOptimizerClient: Sendable {
    let configuration: PromptOptimizerConfiguration

    func healthCheck() async throws {
        var request = request(path: "health")
        request.timeoutInterval = 15
        let (data, response) = try await URLSession.shared.data(for: request)
        try validate(response, data: data)
    }

    func optimize(
        idea: String,
        imageData: [Data],
        audioCount: Int,
        durationSeconds: Int
    ) async throws -> String {
        let images = await Task.detached(priority: .userInitiated) {
            imageData.compactMap { data in autoreleasepool { Self.prepareHistoryImage(data) } }
        }.value
        try Task.checkCancellation()
        guard images.count == imageData.count else { throw PromptOptimizerError.invalidResponse("参考图预处理失败，请重新选择") }
        let request = images.isEmpty
            ? textOnlyRequest(idea: idea, audioCount: audioCount, durationSeconds: durationSeconds)
            : imageRequest(idea: idea, audioCount: audioCount, durationSeconds: durationSeconds, images: images)
        // No blind retry of a potentially billable POST without server-side idempotency.
        return try await optimizedPrompt(for: request)
    }

    private func optimizedPrompt(for request: URLRequest) async throws -> String {
        let (data, response) = try await URLSession.shared.data(for: request)
        try validate(response, data: data)
        let completion = try JSONDecoder().decode(PromptOptimizeResponse.self, from: data)
        let result = completion.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !result.isEmpty else {
            throw PromptOptimizerError.invalidResponse("模型没有返回优化后的提示词")
        }
        return result
    }

    private func textOnlyRequest(idea: String, audioCount: Int, durationSeconds: Int) -> URLRequest {
        var request = request(path: "prompt-optimize")
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(
            PromptOptimizeRequest(
                idea: idea,
                imageCount: 0,
                audioCount: audioCount,
                durationSeconds: durationSeconds
            )
        )
        return request
    }

    private func imageRequest(idea: String, audioCount: Int, durationSeconds: Int, images: [Data]) -> URLRequest {
        let boundary = "FrameMark-\(UUID().uuidString)"
        var request = request(path: "prompt-optimize-with-images")
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = Self.multipartBody(
            idea: idea,
            audioCount: audioCount,
            durationSeconds: durationSeconds,
            images: images,
            boundary: boundary
        )
        return request
    }

    private func request(path: String) -> URLRequest {
        URLRequest(url: URL(string: path, relativeTo: configuration.baseURL)!)
    }

    private func validate(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else {
            throw PromptOptimizerError.invalidResponse("统一 AI 网关未返回 HTTP 响应")
        }
        guard (200..<300).contains(http.statusCode) else {
            let detail = (try? JSONDecoder().decode(GatewayError.self, from: data).detail)
                ?? String(data: data, encoding: .utf8)
                ?? ""
            throw PromptOptimizerError.server(status: http.statusCode, detail: detail)
        }
    }

    private static func prepareHistoryImage(_ data: Data) -> Data? {
        ReferenceImageProcessor.jpegData(from: data, maximumPixelSize: MediaImagePolicy.optimizerPixels, quality: 0.78)
    }

    private static func multipartBody(
        idea: String,
        audioCount: Int,
        durationSeconds: Int,
        images: [Data],
        boundary: String
    ) -> Data {
        var body = Data()
        appendField(name: "idea", value: idea, boundary: boundary, to: &body)
        appendField(name: "audio_count", value: String(audioCount), boundary: boundary, to: &body)
        appendField(name: "duration_seconds", value: String(durationSeconds), boundary: boundary, to: &body)
        for (index, image) in images.enumerated() {
            append("--\(boundary)\r\n", to: &body)
            append(
                "Content-Disposition: form-data; name=\"images\"; filename=\"reference-\(index + 1).jpg\"\r\n",
                to: &body
            )
            append("Content-Type: image/jpeg\r\n\r\n", to: &body)
            body.append(image)
            append("\r\n", to: &body)
        }
        append("--\(boundary)--\r\n", to: &body)
        return body
    }

    private static func appendField(name: String, value: String, boundary: String, to body: inout Data) {
        append("--\(boundary)\r\n", to: &body)
        append("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n", to: &body)
        append("\(value)\r\n", to: &body)
    }

    private static func append(_ text: String, to data: inout Data) {
        data.append(Data(text.utf8))
    }
}

enum PromptOptimizerError: LocalizedError {
    case invalidResponse(String)
    case server(status: Int, detail: String)

    var errorDescription: String? {
        switch self {
        case let .invalidResponse(message): message
        case let .server(status, detail): "统一 AI 网关请求失败（\(status)）：\(detail.prefix(180))"
        }
    }

}

private struct PromptOptimizeRequest: Encodable {
    let idea: String
    let imageCount: Int
    let audioCount: Int
    let durationSeconds: Int

    enum CodingKeys: String, CodingKey {
        case idea
        case imageCount = "image_count"
        case audioCount = "audio_count"
        case durationSeconds = "duration_seconds"
    }
}

private struct PromptOptimizeResponse: Decodable {
    let prompt: String
}

private struct GatewayError: Decodable {
    let detail: String
}
