import SwiftUI

struct ComfySettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var comfySettings: ComfyUISettings
    @EnvironmentObject private var appearance: AppearanceSettings
    @EnvironmentObject private var promptOptimizerSettings: PromptOptimizerSettings
    @State private var testing = false
    @State private var testingOptimizer = false
    @State private var result: String?
    @State private var errorMessage: String?
    @State private var optimizerResult: String?
    @State private var optimizerErrorMessage: String?

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(colors: [FrameMarkTheme.gradientTop, FrameMarkTheme.cinematicBackground, FrameMarkTheme.gradientBottom], startPoint: .topLeading, endPoint: .bottomTrailing)
                    .ignoresSafeArea()
                Form {
                    Section {
                        Picker("配色", selection: $appearance.preference) {
                            ForEach(AppearancePreference.allCases) { preference in
                                Text(preference.title).tag(preference)
                            }
                        }
                        .pickerStyle(.segmented)
                    } header: {
                        Text("外观")
                    } footer: {
                        Text("默认跟随 iPhone 系统外观。日间为白金配色，夜间为黑金配色。")
                    }
                    .listRowBackground(FrameMarkTheme.cinematicRaised)

                    Section("AI 提示词优化服务") {
                        TextField("统一网关地址", text: $promptOptimizerSettings.gatewayURL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)

                    }
                    .listRowBackground(FrameMarkTheme.cinematicRaised)

                    Section {
                        Button { Task { await testOptimizerConnection() } } label: {
                            HStack {
                                Text("测试 AI 优化服务")
                                Spacer()
                                if testingOptimizer { ProgressView() }
                            }
                        }
                        .disabled(testingOptimizer || promptOptimizerSettings.configuration == nil)
                        if let optimizerResult {
                            Label(optimizerResult, systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                        }
                        if let optimizerErrorMessage {
                            Text(optimizerErrorMessage).foregroundStyle(.red).font(.footnote)
                        }
                    } footer: {
                        Text("帧章直接连接 AI 优化服务，无需账号或密钥；模型由服务端统一配置。")
                    }
                    .listRowBackground(FrameMarkTheme.cinematicRaised)

                    Section("连接自己的 ComfyUI") {
                        TextField("IP 或主机名", text: $comfySettings.host)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                        TextField("端口", text: $comfySettings.port)
                            .keyboardType(.numberPad)
                    }
                    .listRowBackground(FrameMarkTheme.cinematicRaised)

                    Section {
                        Button { Task { await testConnection() } } label: {
                            HStack {
                                Text("测试连接")
                                Spacer()
                                if testing { ProgressView() }
                            }
                        }
                        .disabled(testing || comfySettings.configuration == nil)
                        if let result {
                            Label(result, systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                        }
                        if let errorMessage {
                            Text(errorMessage).foregroundStyle(.red).font(.footnote)
                        }
                    } footer: {
                        Text("例如：100.96.156.58 和 55578。帧章不会连接任何云端账户或创作服务；手机需能直接访问这台 ComfyUI。")
                    }
                    .listRowBackground(FrameMarkTheme.cinematicRaised)
                }
                .scrollContentBackground(.hidden)
            }
            .navigationTitle("ComfyUI 设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }.foregroundStyle(FrameMarkTheme.gold)
                }
            }
        }
    }

    private func testConnection() async {
        guard let configuration = comfySettings.configuration else { return }
        testing = true
        result = nil
        errorMessage = nil
        defer { testing = false }
        do {
            try await ComfyUIClient(configuration: configuration).healthCheck()
            result = "已连接到 ComfyUI"
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func testOptimizerConnection() async {
        guard let configuration = promptOptimizerSettings.configuration else { return }
        testingOptimizer = true
        optimizerResult = nil
        optimizerErrorMessage = nil
        defer { testingOptimizer = false }
        do {
            try await PromptOptimizerClient(configuration: configuration).healthCheck()
            optimizerResult = "已连接到 AI 优化服务"
        } catch {
            optimizerErrorMessage = error.localizedDescription
        }
    }
}
