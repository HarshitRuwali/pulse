internal import CryptoKit
internal import Foundation
internal import LocalAuthentication
internal import NitroModules
internal import Security
internal import UIKit
internal import UserNotifications
internal import WidgetKit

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

  func copy(text: String) throws {
    UIPasteboard.general.string = text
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

  func watchAlerts(address: String?, hostLabel: String, prometheusUID: String?, notifies: Bool) throws {
    let defaults = UserDefaults.standard
    defaults.set(prometheusUID, forKey: "alertWatch.prometheusUID")
    if notifies != defaults.bool(forKey: "alertWatch.notifies") {
      defaults.set(notifies, forKey: "alertWatch.notifies")
      if !notifies { UNUserNotificationCenter.current().setBadgeCount(0) }
    }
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
    if defaults.bool(forKey: "alertWatch.notifies") { UNUserNotificationCenter.current().setBadgeCount(ids.count) }
  }

  var lastAlertCheck: Double? {
    let time = UserDefaults.standard.double(forKey: "alertWatch.lastCheck")
    return time > 0 ? time : nil
  }

  func setWidgetData(json: String?) throws {
    guard let name = Bundle.main.object(forInfoDictionaryKey: "PulseAppGroup") as? String,
          let shared = UserDefaults(suiteName: name)
    else { return }
    let data = json.map { Data($0.utf8) }
    guard shared.data(forKey: "widget.fleet") != data else { return }
    shared.set(data, forKey: "widget.fleet")
    WidgetCenter.shared.reloadTimelines(ofKind: "fleet")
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

  // MARK: - Text size

  var textScale: Double {
    return Double(UIFontMetrics(forTextStyle: .body).scaledValue(for: 100)) / 100
  }
  private var textScaleObserver: NSObjectProtocol?
  var onTextScaleChanged: (any Callback<(), Void>)? {
    didSet {
      textScaleObserver.map(NotificationCenter.default.removeObserver)
      textScaleObserver = nil
      guard let callback = onTextScaleChanged else { return }
      textScaleObserver = NotificationCenter.default.addObserver(
        forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main
      ) { _ in try? callback.callSync(()) }
    }
  }

  // MARK: - Crypto

  private static func hex(_ bytes: some Sequence<UInt8>) -> String {
    return bytes.map { String(format: "%02x", $0) }.joined()
  }
  func sha256(text: String) throws -> String {
    return Self.hex(SHA256.hash(data: Data(text.utf8)))
  }
  func hmacSha256(keyHex: String, text: String) throws -> String {
    let digits = Array(keyHex.utf8)
    var key = Data()
    for index in stride(from: 0, to: digits.count, by: 2) {
      guard index + 1 < digits.count, let pair = String(bytes: digits[index...index + 1], encoding: .ascii),
            let byte = UInt8(pair, radix: 16)
      else { throw RuntimeError("The key is not valid.") }
      key.append(byte)
    }
    guard !key.isEmpty else { throw RuntimeError("The key is not valid.") }
    return Self.hex(HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: SymmetricKey(data: key)))
  }
  func randomHex(bytes: Double) throws -> String {
    var buffer = [UInt8](repeating: 0, count: Int(bytes))
    guard SecRandomCopyBytes(kSecRandomDefault, buffer.count, &buffer) == errSecSuccess else {
      throw RuntimeError("The phone could not make a random number.")
    }
    return Self.hex(buffer)
  }

  var reduceMotion: Bool {
    return UIAccessibility.isReduceMotionEnabled
  }
}
