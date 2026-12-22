import Foundation
import Security

/// The Grafana token, kept in the Keychain on this device only.
enum TokenStore {
    private static let account: String = "grafana-token"

    private static var service: String {
        Bundle.main.bundleIdentifier ?? "pulse"
    }

    private static var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func save(_ token: String) throws {
        delete()
        var query: [String: Any] = baseQuery
        query[kSecValueData as String] = Data(token.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status: OSStatus = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw GrafanaError.transport("Could not save the token to the Keychain (status \(status)).")
        }
    }

    static func load() -> String? {
        var query: [String: Any] = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status: OSStatus = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    static func delete() {
        _ = SecItemDelete(baseQuery as CFDictionary)
    }
}
