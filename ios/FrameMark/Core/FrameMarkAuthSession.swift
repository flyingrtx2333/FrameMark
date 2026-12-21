import AuthenticationServices
import Combine
import Foundation
import Security

nonisolated struct FrameMarkUser: Codable, Sendable {
    let id: Int
    let userName: String?
    let userEmail: String?

    enum CodingKeys: String, CodingKey {
        case id
        case userName = "user_name"
        case userEmail = "user_email"
    }

    var displayName: String {
        if let userName, !userName.isEmpty { return userName }
        if let userEmail, !userEmail.isEmpty { return userEmail }
        return "用户 #\(id)"
    }
}

nonisolated struct FrameMarkQuota: Codable, Sendable {
    let authenticated: Bool
    let dailyLimit: Int?
    let lifetimeLimit: Int?
    let used: Int
    let remaining: Int
    let unlimited: Bool
    let resetAt: Date?
    let status: String

    enum CodingKeys: String, CodingKey {
        case authenticated
        case dailyLimit = "daily_limit"
        case lifetimeLimit = "lifetime_limit"
        case used
        case remaining
        case unlimited
        case resetAt = "reset_at"
        case status
    }
}

nonisolated private struct FrameMarkToken: Codable, Sendable {
    let accessToken: String
    let refreshToken: String?
    let tokenType: String

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case refreshToken = "refresh_token"
        case tokenType = "token_type"
    }
}

nonisolated private struct AppleLoginRequest: Encodable, Sendable {
    let identityToken: String
    let authorizationCode: String?
    let userName: String?
    let userEmail: String?

    enum CodingKeys: String, CodingKey {
        case identityToken = "identity_token"
        case authorizationCode = "authorization_code"
        case userName = "user_name"
        case userEmail = "user_email"
    }
}

nonisolated private struct RefreshRequest: Encodable, Sendable {
    let refreshToken: String
    enum CodingKeys: String, CodingKey { case refreshToken = "refresh_token" }
}

nonisolated private struct APIErrorResponse: Decodable, Sendable { let detail: String? }

nonisolated enum FrameMarkAuthTokenVault {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedAccessToken: String?

    static var accessToken: String? {
        lock.lock()
        defer { lock.unlock() }
        return storedAccessToken
    }

    static func update(_ token: String?) {
        lock.lock()
        storedAccessToken = token
        lock.unlock()
    }
}

nonisolated private enum FrameMarkAPI {
    static let baseURL = URL(string: "https://www.flyingrtx.com/api/v1/")!

    static func loginWithApple(
        identityToken: String,
        authorizationCode: String?,
        userName: String?,
        userEmail: String?
    ) async throws -> FrameMarkToken {
        try await request(
            path: "auth/apple/login",
            method: "POST",
            body: AppleLoginRequest(
                identityToken: identityToken,
                authorizationCode: authorizationCode,
                userName: userName,
                userEmail: userEmail
            )
        )
    }

    static func refresh(_ refreshToken: String) async throws -> FrameMarkToken {
        try await request(path: "auth/refresh", method: "POST", body: RefreshRequest(refreshToken: refreshToken))
    }

    static func currentUser(token: String) async throws -> FrameMarkUser {
        try await request(path: "users/me", token: token)
    }

    static func quota(token: String?, deviceID: String) async throws -> FrameMarkQuota {
        try await request(path: "frame-mark/comfyui/quota", token: token, deviceID: deviceID)
    }

    private static func request<Response: Decodable>(
        path: String,
        method: String = "GET",
        token: String? = nil,
        deviceID: String? = nil,
        body: (any Encodable)? = nil
    ) async throws -> Response {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = method
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token, !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let deviceID { request.setValue(deviceID, forHTTPHeaderField: "X-FrameMark-Device-ID") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(AnyEncodable(body))
        }

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw FrameMarkAuthError.message("服务未返回 HTTP 响应") }
        guard (200..<300).contains(http.statusCode) else {
            let detail = (try? JSONDecoder().decode(APIErrorResponse.self, from: data).detail)
                ?? String(data: data, encoding: .utf8)
                ?? "HTTP \(http.statusCode)"
            throw FrameMarkAuthError.server(status: http.statusCode, detail: detail)
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(Response.self, from: data)
    }
}

nonisolated private struct AnyEncodable: Encodable, @unchecked Sendable {
    private let encodeValue: (Encoder) throws -> Void
    init(_ value: any Encodable) { encodeValue = value.encode }
    func encode(to encoder: Encoder) throws { try encodeValue(encoder) }
}

nonisolated enum FrameMarkAuthError: LocalizedError {
    case message(String)
    case server(status: Int, detail: String)

    var errorDescription: String? {
        switch self {
        case let .message(message): message
        case let .server(_, detail): detail
        }
    }

    var statusCode: Int? {
        if case let .server(status, _) = self { return status }
        return nil
    }
}

@MainActor
final class FrameMarkAuthSession: ObservableObject {
    static let shared = FrameMarkAuthSession()
    private var refreshFlight: Task<Void, Error>?
    private var sessionRevision = 0

    func refreshForGeneration() async throws { try await refreshSession() }
    @Published private(set) var currentUser: FrameMarkUser?
    @Published private(set) var quota: FrameMarkQuota?
    @Published private(set) var isWorking = false
    @Published var errorMessage: String?

    private let tokenStore = FrameMarkTokenStore()
    private let deviceID: String
    private var accessToken: String?
    private var refreshToken: String?

    init(defaults: UserDefaults = .standard) {
        let key = "com.flyingrtx.framemark.comfy.deviceID"
        if let stored = defaults.string(forKey: key), !stored.isEmpty {
            deviceID = stored
        } else {
            let created = UUID().uuidString
            defaults.set(created, forKey: key)
            deviceID = created
        }
        accessToken = tokenStore.load(account: "access-token")
        refreshToken = tokenStore.load(account: "refresh-token")
        FrameMarkAuthTokenVault.update(accessToken)
    }

    var isAuthenticated: Bool { currentUser != nil && accessToken != nil }

    var quotaLabel: String {
        guard let quota else { return "正在获取免费额度" }
        if quota.unlimited { return "不限生成次数" }
        if quota.remaining > 0 {
            return quota.authenticated ? "今日可生成 \(quota.remaining) 次" : "可免费生成 1 次"
        }
        return quota.authenticated ? "今日免费次数已用完" : "免费次数已用完，登录后每天可生成 1 次"
    }

    func restore() async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        errorMessage = nil
        do {
            if let token = accessToken {
                do {
                    currentUser = try await FrameMarkAPI.currentUser(token: token)
                } catch let error as FrameMarkAuthError where error.statusCode == 401 {
                    try await refreshSession()
                }
            }
            quota = try await FrameMarkAPI.quota(token: accessToken, deviceID: deviceID)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func handleAppleSignIn(_ result: Result<ASAuthorization, any Error>) async {
        switch result {
        case let .failure(error):
            let nsError = error as NSError
            if nsError.domain == ASAuthorizationError.errorDomain,
               nsError.code == ASAuthorizationError.canceled.rawValue { return }
            errorMessage = "Apple 登录失败：\(error.localizedDescription)"
        case let .success(authorization):
            sessionRevision &+= 1
            refreshFlight?.cancel()
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let tokenData = credential.identityToken,
                  let identityToken = String(data: tokenData, encoding: .utf8),
                  !identityToken.isEmpty else {
                errorMessage = "未获取到 Apple 登录凭证"
                return
            }
            isWorking = true
            defer { isWorking = false }
            errorMessage = nil
            do {
                let fullName = [credential.fullName?.familyName, credential.fullName?.givenName]
                    .compactMap { $0?.isEmpty == false ? $0 : nil }
                    .joined()
                let token = try await FrameMarkAPI.loginWithApple(
                    identityToken: identityToken,
                    authorizationCode: credential.authorizationCode.flatMap { String(data: $0, encoding: .utf8) },
                    userName: fullName.isEmpty ? nil : fullName,
                    userEmail: credential.email
                )
                try save(token)
                currentUser = try await FrameMarkAPI.currentUser(token: token.accessToken)
                quota = try await FrameMarkAPI.quota(token: token.accessToken, deviceID: deviceID)
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    func refreshQuota() async {
        do {
            quota = try await FrameMarkAPI.quota(token: accessToken, deviceID: deviceID)
        } catch let error as FrameMarkAuthError where error.statusCode == 401 {
            do {
                try await refreshSession()
                quota = try await FrameMarkAPI.quota(token: accessToken, deviceID: deviceID)
            } catch {
                errorMessage = error.localizedDescription
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func signOut() {
        sessionRevision &+= 1
        refreshFlight?.cancel()
        try? tokenStore.delete(account: "access-token")
        try? tokenStore.delete(account: "refresh-token")
        accessToken = nil
        refreshToken = nil
        currentUser = nil
        quota = nil
        errorMessage = nil
        FrameMarkAuthTokenVault.update(nil)
        Task { await restore() }
    }

    private func refreshSession() async throws {
        if let refreshFlight { return try await refreshFlight.value }
        let flight = Task { try await self.performSessionRefresh() }
        refreshFlight = flight
        defer { refreshFlight = nil }
        try await flight.value
    }

    private func performSessionRefresh() async throws {
        let revision = sessionRevision
        guard let refreshToken, !refreshToken.isEmpty else {
            signOut()
            throw FrameMarkAuthError.message("登录已过期，请重新登录")
        }
        let refreshed = try await FrameMarkAPI.refresh(refreshToken)
        guard revision == sessionRevision else { throw CancellationError() }
        try Task.checkCancellation()
        try save(refreshed, fallbackRefreshToken: refreshToken)
        let user = try await FrameMarkAPI.currentUser(token: refreshed.accessToken)
        guard revision == sessionRevision else { throw CancellationError() }
        currentUser = user
    }

    private func save(_ token: FrameMarkToken, fallbackRefreshToken: String? = nil) throws {
        let nextRefresh = token.refreshToken?.isEmpty == false ? token.refreshToken : fallbackRefreshToken
        try tokenStore.save(token.accessToken, account: "access-token")
        if let nextRefresh { try tokenStore.save(nextRefresh, account: "refresh-token") }
        accessToken = token.accessToken
        refreshToken = nextRefresh
        FrameMarkAuthTokenVault.update(token.accessToken)
    }
}

nonisolated private struct FrameMarkTokenStore: Sendable {
    private let service = "com.flyingrtx.framemark.auth"

    func load(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func save(_ value: String, account: String) throws {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var insert = query
            attributes.forEach { insert[$0.key] = $0.value }
            guard SecItemAdd(insert as CFDictionary, nil) == errSecSuccess else {
                throw FrameMarkAuthError.message("无法安全保存登录凭证")
            }
        } else if status != errSecSuccess {
            throw FrameMarkAuthError.message("无法更新登录凭证")
        }
    }

    func delete(account: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw FrameMarkAuthError.message("无法清除登录凭证")
        }
    }
}
