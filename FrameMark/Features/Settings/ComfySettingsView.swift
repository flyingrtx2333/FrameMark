import AuthenticationServices
import SwiftUI

struct ComfySettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var comfySettings: ComfyUISettings
    @EnvironmentObject private var appearance: AppearanceSettings
    @EnvironmentObject private var promptOptimizerSettings: PromptOptimizerSettings
    @EnvironmentObject private var authSession: FrameMarkAuthSession

    @State private var testingServices = false
    @State private var serviceResult: String?
    @State private var serviceError: String?

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(
                    colors: [FrameMarkTheme.gradientTop, FrameMarkTheme.cinematicBackground, FrameMarkTheme.gradientBottom],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .ignoresSafeArea()

                Form {
                    Section("账号") {
                        if let user = authSession.currentUser {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(user.displayName)
                                        .font(.headline)
                                    Text(authSession.quotaLabel)
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("退出") { authSession.signOut() }
                                    .foregroundStyle(.red)
                            }
                        } else {
                            Text(authSession.quotaLabel)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            SignInWithAppleButton(.signIn) { request in
                                request.requestedScopes = [.fullName, .email]
                            } onCompletion: { result in
                                Task { await authSession.handleAppleSignIn(result) }
                            }
                            .signInWithAppleButtonStyle(.whiteOutline)
                            .frame(height: 46)
                        }

                        if authSession.isWorking {
                            HStack {
                                ProgressView()
                                Text("正在检查账号")
                                    .foregroundStyle(.secondary)
                            }
                        }
                        if let message = authSession.errorMessage {
                            Text(message)
                                .font(.footnote)
                                .foregroundStyle(.red)
                        }
                    }

                    Section("外观") {
                        Picker("配色", selection: $appearance.preference) {
                            ForEach(AppearancePreference.allCases) { preference in
                                Text(preference.title).tag(preference)
                            }
                        }
                        .pickerStyle(.segmented)
                    }

                    Section("服务") {
                        serviceRow("提示词优化", systemImage: "sparkles", value: "内置")
                        serviceRow(
                            "视频生成",
                            systemImage: "video.fill",
                            value: comfySettings.usesCustomServer ? "自定义" : "内置"
                        )

                        Button {
                            Task { await testServices() }
                        } label: {
                            HStack {
                                Text("检查服务")
                                Spacer()
                                if testingServices {
                                    ProgressView()
                                }
                            }
                        }
                        .disabled(
                            testingServices
                                || promptOptimizerSettings.configuration == nil
                                || comfySettings.configuration == nil
                        )

                        if let serviceResult {
                            Label(serviceResult, systemImage: "checkmark.circle.fill")
                                .foregroundStyle(.green)
                        }
                        if let serviceError {
                            Text(serviceError)
                                .foregroundStyle(.red)
                                .font(.footnote)
                        }
                    }

                    Section("高级设置") {
                        Toggle("自定义 ComfyUI", isOn: $comfySettings.usesCustomServer)
                        if comfySettings.usesCustomServer {
                            TextField("http://主机名:55578", text: $comfySettings.customServerURL)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .keyboardType(.URL)
                        }
                    }
                }
                .scrollContentBackground(.hidden)
                .listStyle(.plain)
                .listRowBackground(Color.clear)
            }
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                        .foregroundStyle(FrameMarkTheme.gold)
                }
            }
        }
        // A sheet has its own presentation environment, so it must observe the
        // preference directly instead of relying on the presenting view.
        .preferredColorScheme(appearance.preferredColorScheme)
    }

    private func serviceRow(_ title: String, systemImage: String, value: String) -> some View {
        HStack {
            Label(title, systemImage: systemImage)
            Spacer()
            Text(value)
                .foregroundStyle(.secondary)
        }
    }

    private func testServices() async {
        guard let optimizerConfiguration = promptOptimizerSettings.configuration else { return }
        guard let comfyConfiguration = comfySettings.configuration else { return }

        testingServices = true
        serviceResult = nil
        serviceError = nil
        defer { testingServices = false }

        do {
            try await PromptOptimizerClient(configuration: optimizerConfiguration).healthCheck()
        } catch {
            serviceError = "提示词优化：\(error.localizedDescription)"
            return
        }

        do {
            try await ComfyUIClient(configuration: comfyConfiguration).healthCheck()
            serviceResult = "服务正常"
        } catch {
            serviceError = "视频生成：\(error.localizedDescription)"
        }
    }
}
