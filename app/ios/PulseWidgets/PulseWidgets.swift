import SwiftUI
import WidgetKit

@main
struct PulseWidgets: WidgetBundle {
  var body: some Widget { FleetWidget() }
}

struct FleetEntry: TimelineEntry {
  var date: Date
  var snapshot: FleetSnapshot?
}

struct FleetProvider: TimelineProvider {
  func placeholder(in context: Context) -> FleetEntry { FleetEntry(date: .now, snapshot: .example) }
  func getSnapshot(in context: Context, completion: @escaping (FleetEntry) -> Void) {
    completion(FleetEntry(date: .now, snapshot: FleetSnapshot.read() ?? (context.isPreview ? .example : nil)))
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<FleetEntry>) -> Void) {
    // The app reloads this when it has news. The later entries let old news look old by itself.
    let snapshot = FleetSnapshot.read()
    let entries = [0, 1, 2, 3, 6, 12, 24, 48].map { Date.now.addingTimeInterval($0 * 3600 + ($0 > 0 ? 60 : 0)) }.map { FleetEntry(date: $0, snapshot: snapshot) }
    completion(Timeline(entries: entries, policy: .atEnd))
  }
}

struct FleetWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "fleet", provider: FleetProvider()) { FleetView(entry: $0) }
      .configurationDisplayName("Fleet")
      .description("Is anything wrong?")
      .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline, .accessoryCircular])
  }
}

struct FleetView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.colorScheme) private var scheme
  let entry: FleetEntry

  var body: some View {
    if let snapshot = entry.snapshot {
      content(snapshot, scheme == .dark ? snapshot.dark : snapshot.light)
    } else {
      Text("Open Pulse to connect").font(.caption).multilineTextAlignment(.center)
        .containerBackground(.fill.tertiary, for: .widget)
    }
  }

  private func isOld(_ s: FleetSnapshot) -> Bool { s.isOld(at: entry.date) }
  private func title(_ s: FleetSnapshot) -> String { s.title(at: entry.date) }
  private func time(_ s: FleetSnapshot) -> Text { Text(Date(timeIntervalSince1970: s.at / 1000), style: .time) }
  private func pixel(_ size: CGFloat) -> Font { .custom("DepartureMono-Regular", size: size) }

  @ViewBuilder
  private func content(_ s: FleetSnapshot, _ c: FleetSnapshot.Colors) -> some View {
    switch family {
    case .accessoryInline:
      Text(title(s))
    case .accessoryCircular:
      VStack(spacing: 0) {
        if isOld(s) || s.alerts == nil {
          Image(systemName: "questionmark").font(.title3.bold())
        } else {
          let count = s.down.count + (s.alerts ?? 0)
          Image(systemName: count == 0 ? "checkmark" : "exclamationmark.triangle.fill").font(.caption)
          Text("\(count)").font(.title3.bold().monospacedDigit())
        }
      }
      .containerBackground(.clear, for: .widget)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(title(s))
    case .accessoryRectangular:
      VStack(alignment: .leading, spacing: 2) {
        Text(title(s)).font(pixel(14)).minimumScaleFactor(0.7).lineLimit(2)
        HStack(spacing: 4) { Text("\(s.up) up · \(s.alerts.map(String.init) ?? "?") alerts ·"); time(s) }.font(.caption2).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .containerBackground(.clear, for: .widget)
    default:
      home(s, c)
    }
  }

  private func home(_ s: FleetSnapshot, _ c: FleetSnapshot.Colors) -> some View {
    let isDown = !s.down.isEmpty
    return VStack(alignment: .leading, spacing: 6) {
      Text(title(s))
        .font(pixel(family == .systemSmall ? 17 : 22))
        .foregroundStyle(Color(hex: isOld(s) || s.alerts == nil ? c.orange : isDown ? c.red : (s.alerts ?? 0) > 0 ? c.orange : c.text))
        .lineLimit(3).minimumScaleFactor(0.6)
      Spacer(minLength: 0)
      if s.spark.count > 1 {
        Spark(values: s.spark)
          .stroke(Color(hex: c.accent), style: StrokeStyle(lineWidth: 1.75, lineCap: .round, lineJoin: .round))
          .frame(height: family == .systemSmall ? 22 : 34)
          .accessibilityHidden(true)
      }
      HStack(spacing: 8) {
        count(s.up, "up", c.green, c)
        if isDown { count(s.down.count, "down", c.red, c) }
        if let alerts = s.alerts, alerts > 0 { count(alerts, family == .systemSmall ? "" : "alerts", c.orange, c) }
        Spacer(minLength: 0)
        time(s).foregroundStyle(Color(hex: isOld(s) ? c.orange : c.dim))
      }
      .font(.caption2.monospacedDigit())
      .lineLimit(1).minimumScaleFactor(0.7)
    }
    .containerBackground(Color(hex: c.bg), for: .widget)
  }

  private func count(_ value: Int, _ title: String, _ color: String, _ c: FleetSnapshot.Colors) -> some View {
    HStack(spacing: 3) {
      Circle().fill(Color(hex: color)).frame(width: 6, height: 6)
      Text(title.isEmpty ? "\(value)" : "\(value) \(title)").foregroundStyle(Color(hex: c.dim))
    }
  }
}

struct Spark: Shape {
  var values: [Double]
  func path(in rect: CGRect) -> Path {
    // Scaled to its own range, so a quiet fleet still shows its shape.
    let low = values.min() ?? 0
    let range = max((values.max() ?? 1) - low, 0.02)
    return Path { path in
      for (i, value) in values.enumerated() {
        let point = CGPoint(
          x: rect.width * CGFloat(i) / CGFloat(values.count - 1),
          y: rect.height * (1 - CGFloat((value - low) / range)))
        if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
      }
    }
  }
}

extension Color {
  init(hex: String) {
    let value = UInt32(hex.dropFirst(), radix: 16) ?? 0x808080
    self.init(.sRGB, red: Double(value >> 16 & 255) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255)
  }
}

extension FleetSnapshot {
  /// For the widget gallery.
  static let example = FleetSnapshot(
    at: Date.now.timeIntervalSince1970 * 1000, up: 12, down: [], alerts: 0,
    spark: [0.2, 0.24, 0.22, 0.3, 0.27, 0.33, 0.25, 0.28, 0.22, 0.26],
    light: Colors(bg: "#FDF7FD", text: "#4A1550", dim: "#70317A", accent: "#C81E6A", green: "#047857", orange: "#B0390A", red: "#C81E1E"),
    dark: Colors(bg: "#1C1722", text: "#F9F6FB", dim: "#D4C7E1", accent: "#F0559B", green: "#34D399", orange: "#FB923C", red: "#F87171"))
}
