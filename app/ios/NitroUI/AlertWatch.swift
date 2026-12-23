import BackgroundTasks
import Foundation
import Security
import UIKit
import UserNotifications
import WidgetKit

/// Checks Grafana for new and resolved alerts while the app is in the background
/// and tells the user. iOS decides when it runs, so this is a convenience and not
/// a pager; the app says when it last ran.
///
/// It is native on purpose: iOS gives a background check a few seconds, and this
/// way it does not need the app's JavaScript. The app writes the settings under
/// `Keys` through PulseKit.
final class AlertWatch: NSObject, UNUserNotificationCenterDelegate {
  static let shared = AlertWatch()

  enum Keys {
    static let address = "alertWatch.address"
    static let hostLabel = "alertWatch.hostLabel"
    static let known = "alertWatch.known"
    static let missing = "alertWatch.missing"
    static let lastCheck = "alertWatch.lastCheck"
    static let opened = "alertWatch.opened"
    static let notifies = "alertWatch.notifies"
    static let prometheusUID = "alertWatch.prometheusUID"
  }
  private static let taskID = (Bundle.main.bundleIdentifier ?? "pulse") + ".alerts"
  private var defaults: UserDefaults { .standard }
  private var isOn: Bool { defaults.string(forKey: Keys.address) != nil }

  /// Must run before the app finishes launching.
  func start() {
    UNUserNotificationCenter.current().delegate = self
    BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.taskID, using: .main) { task in
      self.schedule()
      let work = Task {
        let finished = await self.check()
        task.setTaskCompleted(success: finished)
      }
      task.expirationHandler = { work.cancel() }
    }
    NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
    ) { _ in MainActor.assumeIsolated { self.schedule(); self.checkForTests() } }
  }

  /// The simulator never runs scheduled checks. `-alertWatch.checkNow YES` as a launch
  /// argument runs one each time the app leaves the screen.
  private func checkForTests() {
    guard isOn, defaults.bool(forKey: "alertWatch.checkNow") else { return }
    let time = UIApplication.shared.beginBackgroundTask()
    Task {
      _ = await check()
      UIApplication.shared.endBackgroundTask(time)
    }
  }

  private func schedule() {
    guard isOn else {
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.taskID)
      return
    }
    let request = BGAppRefreshTaskRequest(identifier: Self.taskID)
    request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    try? BGTaskScheduler.shared.submit(request)
  }

  /// False when Grafana could not be read. Nothing is announced then: not
  /// reaching it from a phone is normal, and it does not mean alerts resolved.
  func check() async -> Bool {
    guard let address = defaults.string(forKey: Keys.address), let token = Self.token(),
          let found = await Self.fetch(address: address, token: token)
    else { return false }
    // The user may have signed out or changed server while this was waiting.
    guard defaults.string(forKey: Keys.address) == address else { return false }

    let known = defaults.dictionary(forKey: Keys.known) as? [String: String]
    let current = Dictionary(found.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
    defaults.set(Date().timeIntervalSince1970 * 1000, forKey: Keys.lastCheck)
    await refreshWidgets(address: address, token: token, alerts: current.count)
    // The first check only learns what is already firing.
    guard let known else {
      defaults.set(current, forKey: Keys.known)
      return true
    }

    let label = defaults.string(forKey: Keys.hostLabel) ?? "host"
    let new = found.filter { known[$0.id] == nil }
    // Gone twice in a row: a Grafana that has just started lists no alerts for a while.
    let gone = known.filter { current[$0.key] == nil }
    let goneBefore = Set(defaults.stringArray(forKey: Keys.missing) ?? [])
    let resolved = gone.filter { goneBefore.contains($0.key) }.map(\.value).sorted()
    let waiting = gone.filter { !goneBefore.contains($0.key) }
    defaults.set(current.merging(waiting) { now, _ in now }, forKey: Keys.known)
    defaults.set(Array(waiting.keys), forKey: Keys.missing)
    if new.count > 3 {
      await notify("\(new.count) new alerts", Set(new.map(\.name)).sorted().joined(separator: ", "), sound: true)
    } else {
      for alert in new {
        let text = [alert.labels[label], alert.summary].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ": ")
        await notify(alert.name, text.isEmpty ? "Started firing" : text, sound: true)
      }
    }
    if !resolved.isEmpty {
      await notify("Resolved", resolved.joined(separator: ", "), sound: false)
    }
    if defaults.bool(forKey: Keys.notifies) { try? await UNUserNotificationCenter.current().setBadgeCount(current.count) }
    return true
  }

  private func notify(_ title: String, _ body: String, sound: Bool) async {
    guard defaults.bool(forKey: Keys.notifies) else { return }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = sound ? .default : nil
    content.threadIdentifier = "alerts"
    try? await UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
  }

  // Completion handlers, not async: the async forms crash the Swift 6.4 compiler with C++ interop on.
  // Shows them while the app is open too, and remembers a tap so the app can open Alerts.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    done([.banner, .list, .sound])
  }
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    defaults.set(true, forKey: Keys.opened)
    NotificationCenter.default.post(name: Notification.Name("PulseOpenedFromNotification"), object: nil)
    done()
  }

  // MARK: - Widgets

  /// The rules of hosts() in src/core/grafanaClient.ts as two queries: up means node_exporter
  /// reports and not every scrape target is down.
  private func refreshWidgets(address: String, token: String, alerts: Int) async {
    guard var shown = FleetSnapshot.read(), let uid = defaults.string(forKey: Keys.prometheusUID) else { return }
    let by = "by (\(defaults.string(forKey: Keys.hostLabel) ?? "host"))"
    let label = defaults.string(forKey: Keys.hostLabel) ?? "host"
    let up = "(max \(by) (node_uname_info) unless (max \(by) (up{\(label)!=\"\"}) == 0))"
    async let downNames = Self.names("max \(by) (last_over_time(node_uname_info[30d])) unless \(up)", label, address, uid, token)
    async let upNames = Self.names(up, label, address, uid, token)
    guard let down = await downNames, let running = await upNames, defaults.string(forKey: Keys.address) == address else { return }
    shown.down = down.sorted()
    shown.up = running.count
    shown.alerts = alerts
    shown.at = Date().timeIntervalSince1970 * 1000
    FleetSnapshot.group?.set(try? JSONEncoder().encode(shown), forKey: FleetSnapshot.key)
    WidgetCenter.shared.reloadTimelines(ofKind: "fleet")
  }

  private static func names(_ query: String, _ label: String, _ address: String, _ uid: String, _ token: String) async -> [String]? {
    var parts = URLComponents()
    parts.queryItems = [URLQueryItem(name: "query", value: query)]
    let plus = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B") ?? ""
    let id = uid.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    guard let data = await get("\(address)/api/datasources/proxy/uid/\(id)/api/v1/query?\(plus)", token),
          let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any], root["status"] as? String == "success",
          let result = (root["data"] as? [String: Any])?["result"] as? [[String: Any]]
    else { return nil }
    return result.compactMap { strings($0["metric"])[label] }.filter { !$0.isEmpty }
  }

  // MARK: - Grafana

  struct Alert {
    var name: String
    var labels: [String: String]
    var summary: String
    /// The same text as AlertInstance.id in src/core/parsing.ts, so an alert seen in the app is not announced again.
    var id: String { name + labels.keys.sorted().map { "\($0)=\(labels[$0] ?? "")" }.joined(separator: ",") }
  }

  private static func token() -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Bundle.main.bundleIdentifier ?? "pulse",
      kSecAttrAccount as String: "grafana-token",
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  /// The same two requests as alerts() in src/core/grafanaClient.ts, without pending.
  private static func fetch(address: String, token: String) async -> [Alert]? {
    async let active = answer(address, "state=firing&state=error&state=nodata&state=recovering", token)
    async let broken = answer(address, "health=error&health=nodata", token)
    guard let first = await active, let second = await broken else { return nil }
    return first + second
  }

  private static func answer(_ address: String, _ query: String, _ token: String) async -> [Alert]? {
    guard let data = await get("\(address)/api/prometheus/grafana/api/v1/rules?\(query)", token) else { return nil }
    return parse(data)
  }

  private static func get(_ address: String, _ token: String) async -> Data? {
    guard let url = URL(string: address) else { return nil }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
    request.httpShouldHandleCookies = false
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    guard let (data, response) = try? await URLSession.shared.data(for: request, delegate: NoRedirects()),
          (response as? HTTPURLResponse)?.statusCode == 200
    else { return nil }
    return data
  }

  private static func strings(_ value: Any?) -> [String: String] {
    return (value as? [String: Any] ?? [:]).compactMapValues { $0 as? String }
  }

  static func parse(_ data: Data) -> [Alert]? {
    guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          root["status"] as? String == "success",
          let groups = (root["data"] as? [String: Any])?["groups"] as? [[String: Any]]
    else { return nil }
    var found: [Alert] = []
    for group in groups {
      for rule in group["rules"] as? [[String: Any]] ?? [] {
        let entries = (rule["alerts"] as? [[String: Any]] ?? []).map { entry in
          (state: (entry["state"] as? String ?? "").lowercased().split(separator: " ").first.map(String.init) ?? "", entry: entry)
        }
        let live = entries.filter { ["alerting", "firing", "recovering", "nodata", "error", "pending"].contains($0.state) }
        for (state, entry) in live where state != "pending" {
          let labels = strings(entry["labels"])
          found.append(Alert(name: labels["alertname"] ?? "Alert", labels: labels, summary: strings(entry["annotations"])["summary"] ?? ""))
        }
        // A rule that cannot run may have no instance to say so.
        if live.isEmpty, ["error", "nodata"].contains(rule["health"] as? String ?? "") {
          var labels = strings(rule["labels"])
          labels["alertname"] = rule["name"] as? String ?? "Alert"
          labels["grafana_folder"] = group["file"] as? String ?? ""
          found.append(Alert(name: labels["alertname"] ?? "Alert", labels: labels, summary: "This alert rule cannot be evaluated"))
        }
      }
    }
    return found
  }
}

/// The token must not follow a redirect anywhere.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler done: @escaping (URLRequest?) -> Void
  ) { done(nil) }
}
