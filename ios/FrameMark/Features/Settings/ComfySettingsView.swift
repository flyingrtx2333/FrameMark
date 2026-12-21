import AuthenticationServices
import SwiftUI

struct ComfySettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var appearance: AppearanceSettings
    @EnvironmentObject private var authSession: FrameMarkAuthSession
    @EnvironmentObject private var languageSettings: LanguageSettings

    @State private var refreshingQuota = false

    var body: some View {
        NavigationStack {
            ZStack {
                LinearGradient(
                    colors: [FrameMarkTheme.gradientTop, FrameMarkTheme.cinematicBackground, FrameMarkTheme.gradientBottom],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 28) {
                        settingsSection("账号") {
                        if let user = authSession.currentUser {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(user.displayName)
                                        .font(.headline)
                                }
                                Spacer()
                                Button("退出") { authSession.signOut() }
                                    .foregroundStyle(.red)
                            }
                        } else {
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

                        settingsSection("生成额度") {
                            quotaCard
                        }

                        settingsSection("外观") {
                        Picker("配色", selection: $appearance.preference) {
                            ForEach(AppearancePreference.allCases) { preference in
                                Text(preference.title).tag(preference)
                            }
                        }
                        .pickerStyle(.segmented)
                        }

                        settingsSection("语言") {
                        Picker("语言", selection: $languageSettings.language) {
                            ForEach(AppLanguage.allCases) { language in
                                Text(language.title).tag(language)
                            }
                        }
                        .pickerStyle(.menu)
                        }

                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 22)
                }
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

    private var quotaCard: some View {
        HStack(spacing: 13) {
            Image(systemName: quotaSystemImage)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(FrameMarkTheme.gold)
                .frame(width: 42, height: 42)
                .background(FrameMarkTheme.gold.opacity(0.12))
                .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))

            VStack(alignment: .leading, spacing: 3) {
                Text("视频生成")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(FrameMarkTheme.cinematicText)
                Text(authSession.quotaLabel)
                    .font(.footnote)
                    .foregroundStyle(FrameMarkTheme.cinematicMuted)
            }

            Spacer(minLength: 8)

            Button {
                Task { await refreshQuota() }
            } label: {
                if refreshingQuota {
                    ProgressView()
                        .controlSize(.small)
                        .tint(FrameMarkTheme.gold)
                        .frame(width: 34, height: 34)
                } else {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(FrameMarkTheme.gold)
                        .frame(width: 34, height: 34)
                }
            }
            .buttonStyle(.plain)
            .disabled(refreshingQuota)
            .accessibilityLabel("刷新生成额度")
        }
        .cinematicPanel()
    }

    private var quotaSystemImage: String {
        guard let quota = authSession.quota else { return "hourglass" }
        return quota.unlimited || quota.remaining > 0 ? "sparkles" : "nosign"
    }

    private func refreshQuota() async {
        guard !refreshingQuota else { return }
        refreshingQuota = true
        await authSession.refreshQuota()
        refreshingQuota = false
    }

    private func settingsSection<Content: View>(
        _ title: LocalizedStringKey,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            Text(title)
                .font(.caption.weight(.bold))
                .foregroundStyle(FrameMarkTheme.cinematicMuted)
                .textCase(.uppercase)
            content()
        }
    }

}
