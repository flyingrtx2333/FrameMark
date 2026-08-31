import Foundation

struct PromptOptimizerClient: Sendable {
    let configuration: PromptOptimizerConfiguration

    func healthCheck() async throws {
        var request = request(path: "health")
        request.timeoutInterval = 15
        let (data, response) = try await URLSession.shared.data(for: request)
        try validate(response, data: data)
    }

    func optimize(idea: String, imageCount: Int, audioCount: Int) async throws -> String {
        let payload = PromptOptimizeRequest(
            idea: idea,
            imageCount: imageCount,
            audioCount: audioCount
        )
        var request = request(path: "prompt-optimize")
        request.httpMethod = "POST"
        request.timeoutInterval = 90
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(payload)
        let (data, response) = try await URLSession.shared.data(for: request)
        try validate(response, data: data)
        let completion = try JSONDecoder().decode(PromptOptimizeResponse.self, from: data)
        let result = completion.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !result.isEmpty else {
            throw PromptOptimizerError.invalidResponse("模型没有返回优化后的提示词")
        }
        return result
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

    enum CodingKeys: String, CodingKey {
        case idea
        case imageCount = "image_count"
        case audioCount = "audio_count"
    }
}

private struct PromptOptimizeResponse: Decodable {
    let prompt: String
}

private struct GatewayError: Decodable {
    let detail: String
}
