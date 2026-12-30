import Foundation

/// What the widgets show. The app writes it after each load and AlertWatch updates the
/// alerts in the background; the widgets never talk to Grafana and never see a token.
/// This file is in both targets.
struct FleetSnapshot: Codable, Equatable {
  struct Colors: Codable, Equatable {
    var bg: String
    var text: String
    var dim: String
    var accent: String
    var green: String
    var orange: String
    var red: String
  }
  /// When the machines were read, in epoch milliseconds.
  var at: Double
  var up: Int
  var down: [String]
  /// Nil when they could not be read.
  var alerts: Int?
  /// Average CPU over the last hour, 0 to 1.
  var spark: [Double]
  var light: Colors
  var dark: Colors

  static let key = "widget.fleet"
  static var group: UserDefaults? {
    guard let name = Bundle.main.object(forInfoDictionaryKey: "PulseAppGroup") as? String else { return nil }
    return UserDefaults(suiteName: name)
  }
  static func read() -> FleetSnapshot? {
    guard let data = group?.data(forKey: key) else { return nil }
    return try? JSONDecoder().decode(FleetSnapshot.self, from: data)
  }

  /// Past two hours it is no longer news, and saying "all quiet" would be a guess.
  func isOld(at now: Date) -> Bool { now.timeIntervalSince1970 * 1000 - at > 2 * 3_600_000 }
  func title(at now: Date) -> String {
    guard isOld(at: now) else { return headline }
    let hours = Int((now.timeIntervalSince1970 * 1000 - at) / 3_600_000)
    return hours < 48 ? "no news for \(hours)h." : "no news for \(hours / 24) days."
  }

  /// The same words as fleetHeadline in src/core/fleet.ts.
  private var headline: String {
    if down.count == 1 { return "\(down[0].lowercased()) is down." }
    if down.count > 1 { return "\(down.count) machines are down." }
    guard let alerts else { return "alerts unknown." }
    if alerts > 0 { return alerts == 1 ? "one thing needs you." : "\(alerts) things need you." }
    return "all quiet."
  }
}
