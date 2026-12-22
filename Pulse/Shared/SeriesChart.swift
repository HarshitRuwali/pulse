import Charts
import SwiftUI

/// Line chart with one colour per series and optional threshold lines.
struct SeriesChart: View {
    private let series: [Series]
    private let unit: String?
    private let thresholds: [Threshold]
    private let height: CGFloat

    init(series: [Series], unit: String?, thresholds: [Threshold] = [], height: CGFloat = 180) {
        self.series = series
        self.unit = unit
        self.thresholds = thresholds
        self.height = height
    }

    private var hasPoints: Bool {
        series.contains { item in item.points.contains { $0.value.isFinite } }
    }

    var body: some View {
        if hasPoints {
            chart
        } else {
            Text("No data in this range")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .frame(height: height)
        }
    }

    private var lines: [ChartLine] {
        var seen: [String: Int] = [:]
        var result: [ChartLine] = []
        for (index, item) in series.enumerated() {
            // Series with the same legend text must stay separate lines.
            let count: Int = (seen[item.name] ?? 0) + 1
            seen[item.name] = count
            let name: String = count > 1 ? "\(item.name) (\(count))" : item.name
            let points: [TimePoint] = item.points.filter { $0.value.isFinite }
            result.append(ChartLine(id: index, name: name, points: points))
        }
        return result
    }

    private var thresholdLines: [ThresholdLine] {
        var result: [ThresholdLine] = []
        for (index, threshold) in thresholds.enumerated() {
            if let value = threshold.value {
                result.append(ThresholdLine(id: index, value: value, color: GrafanaColor.color(threshold.color)))
            }
        }
        return result
    }

    private var chart: some View {
        Chart {
            ForEach(lines) { line in
                ForEach(line.points, id: \.self) { point in
                    LineMark(
                        x: .value("Time", point.date),
                        y: .value("Value", point.value)
                    )
                    .foregroundStyle(by: .value("Series", line.name))
                }
            }
            ForEach(thresholdLines) { line in
                RuleMark(y: .value("Threshold", line.value))
                    .foregroundStyle(line.color)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
            }
        }
        .chartYAxis {
            AxisMarks { mark in
                AxisGridLine()
                AxisValueLabel {
                    if let value = mark.as(Double.self) {
                        Text(Units.format(value, unit: unit))
                    }
                }
            }
        }
        .chartLegend(series.count > 1 ? .visible : .hidden)
        .frame(height: height)
    }
}

private struct ChartLine: Identifiable {
    let id: Int
    let name: String
    let points: [TimePoint]
}

private struct ThresholdLine: Identifiable {
    let id: Int
    let value: Double
    let color: Color
}

#Preview {
    let now: Date = Date()
    var points: [TimePoint] = []
    for index in 0..<60 {
        let offset: TimeInterval = Double(index - 60) * 60
        let value: Double = Double(20 + (index * 7) % 40)
        points.append(TimePoint(date: now.addingTimeInterval(offset), value: value))
    }
    return SeriesChart(
        series: [Series(name: "host-a", labels: [:], points: points)],
        unit: "percent",
        thresholds: [Threshold(value: nil, color: "green"), Threshold(value: 80, color: "red")]
    )
    .padding()
}
