import Foundation

struct ComfyUIClient: Sendable {
    let configuration: ComfyUIConfiguration

    func healthCheck() async throws {
        let _: ComfySystemStats = try await request(path: "/system_stats")
    }

    func uploadReference(data: Data, fileName: String, contentType: String) async throws -> String {
        let boundary = "Boundary-\(UUID().uuidString)"
        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"image\"; filename=\"\(fileName)\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: \(contentType)\r\n\r\n".data(using: .utf8)!)
        body.append(data)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        var request = makeRequest(path: "/upload/image")
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (responseData, response) = try await URLSession.shared.data(for: request)
        try validate(response, data: responseData)
        let uploaded = try JSONDecoder().decode(ComfyUploadResponse.self, from: responseData)
        guard !uploaded.name.isEmpty else { throw ComfyUIError.invalidResponse("上传结果未包含文件名") }
        let subfolder = uploaded.subfolder ?? ""
        return subfolder.isEmpty ? uploaded.name : "\(subfolder)/\(uploaded.name)"
    }

    func queueH3Video(_ request: ComfyH3Request, imageReferences: [String], audioReferences: [String]) async throws -> String {
        let workflow = ComfyH3Workflow.make(request: request, imageReferences: imageReferences, audioReferences: audioReferences)
        let payload: [String: Any] = [
            "client_id": UUID().uuidString,
            "prompt": workflow,
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        var urlRequest = makeRequest(path: "/prompt")
        urlRequest.httpMethod = "POST"
        urlRequest.timeoutInterval = 60
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.httpBody = data
        let (responseData, response) = try await URLSession.shared.data(for: urlRequest)
        try validate(response, data: responseData)
        let result = try JSONDecoder().decode(ComfyPromptResponse.self, from: responseData)
        guard !result.promptID.isEmpty else { throw ComfyUIError.invalidResponse("ComfyUI 未返回任务 ID") }
        return result.promptID
    }

    func outputFile(for promptID: String) async throws -> ComfyOutputFile? {
        var request = makeRequest(path: "/history/\(promptID)")
        request.timeoutInterval = 30
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ComfyUIError.invalidResponse("服务未返回 HTTP 响应") }
        if http.statusCode == 404 { return nil }
        try validate(http, data: data)
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let history = root[promptID] as? [String: Any],
              let outputs = history["outputs"] as? [String: Any]
        else { return nil }

        let orderedOutputs = [outputs["92"]].compactMap { $0 as? [String: Any] } + outputs.values.compactMap { $0 as? [String: Any] }
        for output in orderedOutputs {
            for key in ["gifs", "videos", "images"] {
                guard let files = output[key] as? [[String: Any]] else { continue }
                for file in files {
                    guard let filename = file["filename"] as? String, !filename.isEmpty else { continue }
                    return ComfyOutputFile(
                        filename: filename,
                        subfolder: file["subfolder"] as? String ?? "",
                        type: file["type"] as? String ?? "output"
                    )
                }
            }
        }
        return nil
    }

    func outputURL(for file: ComfyOutputFile) -> URL {
        var components = URLComponents(url: url(path: "/view"), resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "filename", value: file.filename),
            URLQueryItem(name: "subfolder", value: file.subfolder),
            URLQueryItem(name: "type", value: file.type),
        ]
        return components.url!
    }

    func downloadOutput(for file: ComfyOutputFile) async throws -> URL {
        var request = URLRequest(url: outputURL(for: file))
        request.timeoutInterval = 180
        if configuration.usesGateway {
            request.setValue(configuration.deviceID, forHTTPHeaderField: "X-FrameMark-Device-ID")
            if let token = FrameMarkAuthTokenVault.accessToken {
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
        }

        let (temporaryURL, response) = try await URLSession.shared.download(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw ComfyUIError.invalidResponse("视频下载未返回 HTTP 响应")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw ComfyUIError.server(status: http.statusCode, detail: "视频下载失败")
        }
        let values = try temporaryURL.resourceValues(forKeys: [.fileSizeKey])
        guard let fileSize = values.fileSize, fileSize > 16 else {
            throw ComfyUIError.invalidResponse("生成视频为空或已损坏")
        }
        let header = try Data(contentsOf: temporaryURL, options: .mappedIfSafe).prefix(12)
        guard header.count >= 12,
              String(data: header.dropFirst(4).prefix(4), encoding: .ascii) == "ftyp"
        else {
            throw ComfyUIError.invalidResponse("生成结果不是有效的 MP4 视频")
        }

        let stagedURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("framemark-output-\(UUID().uuidString).mp4")
        try FileManager.default.copyItem(at: temporaryURL, to: stagedURL)
        return stagedURL
    }

    private func request<Response: Decodable>(path: String) async throws -> Response {
        let (data, response) = try await URLSession.shared.data(for: makeRequest(path: path))
        try validate(response, data: data)
        return try JSONDecoder().decode(Response.self, from: data)
    }

    private func url(path: String) -> URL {
        configuration.baseURL.appendingPathComponent(path.trimmingCharacters(in: CharacterSet(charactersIn: "/")))
    }

    private func makeRequest(path: String) -> URLRequest {
        var request = URLRequest(url: url(path: path))
        if configuration.usesGateway {
            request.setValue(configuration.deviceID, forHTTPHeaderField: "X-FrameMark-Device-ID")
            if let token = FrameMarkAuthTokenVault.accessToken {
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
        }
        return request
    }

    private func validate(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw ComfyUIError.invalidResponse("服务未返回 HTTP 响应") }
        guard (200..<300).contains(http.statusCode) else {
            let detail = String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
            throw ComfyUIError.server(status: http.statusCode, detail: detail)
        }
    }
}

struct ComfyH3Request: Sendable {
    let prompt: String
    let durationSeconds: Int
    let aspectRatio: String
    let megapixels: Double
    let referenceMode: String
    let useLightningLoRA: Bool
    let seed: Int64
}

struct ComfyOutputFile: Sendable {
    let filename: String
    let subfolder: String
    let type: String
}

enum ComfyUIError: LocalizedError {
    case invalidResponse(String)
    case server(status: Int, detail: String)

    var errorDescription: String? {
        switch self {
        case let .invalidResponse(message): return message
        case let .server(status, detail): return "ComfyUI 请求失败（\(status)）：\(detail.prefix(180))"
        }
    }
}

private struct ComfySystemStats: Decodable { let system: ComfySystem? }
private struct ComfySystem: Decodable { let os: String? }
private struct ComfyUploadResponse: Decodable { let name: String; let subfolder: String? }
private struct ComfyPromptResponse: Decodable {
    let promptID: String
    enum CodingKeys: String, CodingKey { case promptID = "prompt_id" }
}

private enum ComfyH3Workflow {
    static func make(request: ComfyH3Request, imageReferences: [String], audioReferences: [String]) -> [String: Any] {
        let frames = quantizedFrames(for: request.durationSeconds)
        func link(_ node: String, _ output: Int = 0) -> [Any] { [node, output] }
        func node(_ type: String, _ title: String, _ inputs: [String: Any]) -> [String: Any] {
            ["class_type": type, "_meta": ["title": title], "inputs": inputs]
        }
        var h3Inputs: [String: Any] = [
            "prompt": link("138"), "width": link("115"), "height": link("115", 1), "length": link("131"),
            "ref_image_size": request.referenceMode, "clip": link("128"), "vae": link("119"), "audio_vae": link("120"),
        ]
        var workflow: [String: Any] = [
            "92": node("SaveVideo", "保存视频", ["filename_prefix": "video/MiniMax_H3", "format": "mp4", "codec": "auto", "video": link("130")]),
            "115": node("ResolutionSelector", "Resolution Selector (Size)", ["aspect_ratio": request.aspectRatio, "megapixels": request.megapixels, "multiple": 32]),
            "119": node("VAELoader", "加载VAE", ["vae_name": "minimax_h3_video_vae_fp16.safetensors"]),
            "120": node("VAELoader", "加载VAE", ["vae_name": "minimax_h3_audio_vae_fp32.safetensors"]),
            "121": node("VAEDecodeAudio", "VAE解码（音频）", ["samples": link("125"), "vae": link("120")]),
            "122": node("VAEDecode", "VAE解码", ["samples": link("125"), "vae": link("119")]),
            "123": node("KSamplerSelect", "K采样器选择", ["sampler_name": "res_multistep"]),
            "124": node("BasicScheduler", "基本调度器", ["scheduler": "simple", "steps": link("142"), "denoise": 1, "model": link("127")]),
            "125": node("SamplerCustomAdvanced", "自定义采样器（高级）", ["noise": link("129"), "guider": link("126"), "sampler": link("123"), "sigmas": link("124"), "latent_image": link("136", 1)]),
            "126": node("BasicGuider", "基本引导器", ["model": link("141"), "conditioning": link("136")]),
            "127": node("UNETLoader", "UNet加载器", ["unet_name": "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "weight_dtype": "default"]),
            "128": node("CLIPLoader", "加载CLIP", ["clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "type": "minimax", "device": "default"]),
            "129": node("RandomNoise", "随机噪波", ["noise_seed": request.seed]),
            "130": node("CreateVideo", "创建视频", ["fps": 24, "bit_depth": 8, "images": link("122"), "audio": link("121")]),
            "131": node("PrimitiveInt", "Frames", ["value": frames]),
            "132": node("PrimitiveFloat", "Duration", ["value": request.durationSeconds]),
            "136": node("MiniMaxH3ReferenceToVideo", "MiniMax H3 Reference to Video", h3Inputs),
            "138": node("PrimitiveStringMultiline", "Input Text (Prompt)", ["value": request.prompt]),
            "141": node("ComfySwitchNode", "If/Else Switch (model)", ["switch": link("146"), "on_false": link("127"), "on_true": link("145")]),
            "142": node("ComfySwitchNode", "If/Else Switch (Steps)", ["switch": link("146"), "on_false": link("143"), "on_true": link("144")]),
            "143": node("PrimitiveInt", "Int (Full)", ["value": 20]),
            "144": node("PrimitiveInt", "Int (Lightning LoRA)", ["value": 4]),
            "145": node("LoraLoaderModelOnly", "LoRA加载器（仅模型）", ["lora_name": "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors", "strength_model": 1, "model": link("127")]),
            "146": node("PrimitiveBoolean", "Boolean (Enable Lightning LoRA)", ["value": request.useLightningLoRA]),
        ]

        for (index, referenceName) in imageReferences.enumerated() {
            let nodeID = "\(201 + index)"
            workflow[nodeID] = node("LoadImage", "参考图 \(index + 1)", ["image": referenceName])
            h3Inputs["ref_images.ref_image_\(index)"] = link(nodeID)
        }
        for (index, referenceName) in audioReferences.enumerated() {
            let nodeID = "\(221 + index)"
            workflow[nodeID] = node("LoadAudio", "参考音频 \(index + 1)", ["audio": referenceName])
            h3Inputs["ref_audios.ref_audio_\(index)"] = link(nodeID)
        }
        workflow["136"] = node("MiniMaxH3ReferenceToVideo", "MiniMax H3 Reference to Video", h3Inputs)
        return workflow
    }

    private static func quantizedFrames(for seconds: Int) -> Int {
        let frames = max(5, Int((Double(seconds) * 24).rounded()))
        return frames + (5 - frames % 17) % 17
    }
}
