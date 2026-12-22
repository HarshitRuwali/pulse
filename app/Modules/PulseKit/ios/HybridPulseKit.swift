internal import Foundation
internal import LocalAuthentication
internal import NitroModules
internal import Security
internal import UIKit
internal import UserNotifications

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
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else {
      throw RuntimeError("Could not read the Keychain (status \(status)).")
    }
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
      DispatchQueue.main.async {
        // Kept until here: a context that goes away takes its question with it.
        withExtendedLifetime(context) { promise.resolve(result: result) }
      }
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

  // MARK: - Background alert checks. The keys are shared with AlertWatch.swift.

  func notificationPermission() throws -> any Promise<NotificationPermission> {
    let promise: any Promise<NotificationPermission> = .pending()
    UNUserNotificationCenter.current().getNotificationSettings { settings in
      let result: NotificationPermission
      switch settings.authorizationStatus {
      case .authorized, .provisional, .ephemeral: result = .on
      case .notDetermined: result = .undecided
      default: result = .off
      }
      DispatchQueue.main.async { promise.resolve(result: result) }
    }
    return promise
  }

  func requestNotifications() throws -> any Promise<NotificationPermission> {
    let promise: any Promise<NotificationPermission> = .pending()
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
      DispatchQueue.main.async { promise.resolve(result: granted ? .on : .off) }
    }
    return promise
  }

  func watchAlerts(address: String?, hostLabel: String) throws {
    let defaults = UserDefaults.standard
    guard defaults.string(forKey: "alertWatch.address") != address || address == nil else {
      defaults.set(hostLabel, forKey: "alertWatch.hostLabel")
      return
    }
    // Another server, or none: what was known about the old one means nothing.
    for key in ["address", "hostLabel", "known", "missing", "lastCheck", "opened"] {
      defaults.removeObject(forKey: "alertWatch." + key)
    }
    guard let address else {
      UNUserNotificationCenter.current().removeAllDeliveredNotifications()
      UNUserNotificationCenter.current().setBadgeCount(0)
      return
    }
    defaults.set(address, forKey: "alertWatch.address")
    defaults.set(hostLabel, forKey: "alertWatch.hostLabel")
  }

  func markAlertsSeen(ids: [String], names: [String]) throws {
    let defaults = UserDefaults.standard
    guard defaults.string(forKey: "alertWatch.address") != nil else { return }
    defaults.set(Dictionary(zip(ids, names), uniquingKeysWith: { first, _ in first }), forKey: "alertWatch.known")
    defaults.removeObject(forKey: "alertWatch.missing")
    UNUserNotificationCenter.current().setBadgeCount(ids.count)
  }

  var lastAlertCheck: Double? {
    let time = UserDefaults.standard.double(forKey: "alertWatch.lastCheck")
    return time > 0 ? time : nil
  }

  private var openedObserver: NSObjectProtocol?
  var onOpenedFromNotification: (any Callback<(), Void>)? {
    didSet {
      openedObserver.map(NotificationCenter.default.removeObserver)
      openedObserver = nil
      guard let callback = onOpenedFromNotification else { return }
      openedObserver = NotificationCenter.default.addObserver(
        forName: Notification.Name("PulseOpenedFromNotification"), object: nil, queue: .main
      ) { _ in try? callback.callSync(()) }
    }
  }

  func takeOpenedFromNotification() throws -> Bool {
    defer { UserDefaults.standard.removeObject(forKey: "alertWatch.opened") }
    return UserDefaults.standard.bool(forKey: "alertWatch.opened")
  }

  var reduceMotion: Bool {
    return UIAccessibility.isReduceMotionEnabled
  }
}
