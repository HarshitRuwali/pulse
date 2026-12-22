internal import Foundation
internal import LocalAuthentication
internal import NitroModules
internal import Security
internal import UIKit

final class HybridPulseKit: HybridPulseKitSpec {
  private func query(_ key: String) -> [String: Any] {
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Bundle.main.bundleIdentifier ?? "pulse",
      kSecAttrAccount as String: key,
    ]
  }

  func getSecret(key: String) throws -> String? {
    var lookup = query(key)
    lookup[kSecReturnData as String] = true
    lookup[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(lookup as CFDictionary, &result)
    guard status == errSecSuccess, let data = result as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  func setSecret(key: String, value: String) throws {
    let attributes: [String: Any] = [
      kSecValueData as String: Data(value.utf8),
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    // Update first, so a failed write never loses the secret already stored.
    var status = SecItemUpdate(query(key) as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(query(key).merging(attributes) { $1 } as CFDictionary, nil)
    }
    guard status == errSecSuccess else {
      throw RuntimeError("Could not save to the Keychain (status \(status)).")
    }
  }

  func deleteSecret(key: String) throws {
    let status = SecItemDelete(query(key) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw RuntimeError("Could not remove from the Keychain (status \(status)).")
    }
  }

  func authenticate(reason: String) throws -> any Promise<AuthResult> {
    // A new context each time: a reused one can answer from an earlier unlock.
    let context = LAContext()
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
      return .resolved(with: .unavailable)
    }
    let promise: any Promise<AuthResult> = .pending()
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { passed, error in
      let result = passed ? AuthResult.ok : Self.result(for: error)
      DispatchQueue.main.async { promise.resolve(result: result) }
    }
    return promise
  }

  private static func result(for error: Error?) -> AuthResult {
    switch (error as? LAError)?.code {
    case .userCancel, .appCancel, .systemCancel: return .cancelled
    case .passcodeNotSet: return .unavailable
    default: return .failed
    }
  }

  func haptic(kind: HapticKind) throws {
    switch kind {
    case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.65)
    case .selection: UISelectionFeedbackGenerator().selectionChanged()
    case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
    case .warning: UINotificationFeedbackGenerator().notificationOccurred(.warning)
    case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
    }
  }

  func hasTailnetAddress() throws -> Bool {
    return TailnetAddress.isPresent()
  }

  func announce(message: String) throws {
    UIAccessibility.post(notification: .announcement, argument: message)
  }

  var reduceMotion: Bool {
    return UIAccessibility.isReduceMotionEnabled
  }
}
