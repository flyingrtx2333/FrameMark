import Foundation

struct ComfyOutputFile: Sendable, Equatable {
    let filename: String
    let subfolder: String
    let type: String
}

enum ComfyUIError: LocalizedError {
    case invalidResponse(String)
    case server(status: Int, detail: String)
    case executionFailed(String)

    var errorDescription: String? {
        switch self {
        case let .invalidResponse(message), let .executionFailed(message): message
        case let .server(status, detail): "ComfyUI 请求失败（\(status)）：\(detail.prefix(180))"
        }
    }
}

enum ComfyHistoryParser {
    static func output(data: Data, promptID: String) throws -> ComfyOutputFile? {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ComfyUIError.invalidResponse("历史响应格式不正确")
        }
        guard let history = root[promptID] as? [String: Any] else { return nil }
        let status = history["status"] as? [String: Any] ?? [:]
        let messages = status["messages"] as? [[Any]] ?? []
        if status["status_str"] as? String == "error" || messages.contains(where: {
            guard let type = $0.first as? String else { return false }
            return type == "execution_error" || type == "execution_interrupted"
        }) {
            throw ComfyUIError.executionFailed("服务器报告任务失败或已被中断，请检查工作流后重新生成")
        }
        let outputs = history["outputs"] as? [String: Any] ?? [:]
        // Prefer SaveVideo; inspect each node only once and ignore reference/preview images.
        let nodeIDs = ["92"] + outputs.keys.filter { $0 != "92" }.sorted()
        for nodeID in nodeIDs {
            guard let output = outputs[nodeID] as? [String: Any] else { continue }
            for key in ["videos", "gifs", "images"] {
                guard let files = output[key] as? [[String: Any]] else { continue }
                for file in files {
                    guard let filename = file["filename"] as? String,
                          (filename as NSString).pathExtension.lowercased() == "mp4" else { continue }
                    return ComfyOutputFile(filename: filename, subfolder: file["subfolder"] as? String ?? "",
                                           type: file["type"] as? String ?? "output")
                }
            }
        }
        if status["completed"] as? Bool == true {
            throw ComfyUIError.executionFailed("任务已结束，但工作流没有输出 MP4 视频")
        }
        return nil
    }
}
