import Foundation

/// Formats numbers the way Grafana unit ids describe them.
enum Units {
    static func format(_ value: Double, unit: String?, decimals: Int? = nil) -> String {
        guard value.isFinite else { return "-" }
        switch unit ?? "none" {
        case "percent":
            return number(value, decimals) + "%"
        case "percentunit":
            return number(value * 100, decimals) + "%"
        case "bytes":
            return scaled(value, base: 1024, suffixes: ["B", "KiB", "MiB", "GiB", "TiB", "PiB"], decimals: decimals)
        case "decbytes":
            return scaled(value, base: 1000, suffixes: ["B", "kB", "MB", "GB", "TB", "PB"], decimals: decimals)
        case "Bps":
            return scaled(value, base: 1000, suffixes: ["B/s", "kB/s", "MB/s", "GB/s", "TB/s", "PB/s"], decimals: decimals)
        case "binBps":
            return scaled(value, base: 1024, suffixes: ["B/s", "KiB/s", "MiB/s", "GiB/s", "TiB/s", "PiB/s"], decimals: decimals)
        case "bps":
            return scaled(value, base: 1000, suffixes: ["b/s", "kb/s", "Mb/s", "Gb/s", "Tb/s", "Pb/s"], decimals: decimals)
        case "s", "dtdurations":
            return duration(value, decimals)
        case "ms":
            if abs(value) < 1000 {
                return number(value, decimals) + "ms"
            }
            return duration(value / 1000, decimals)
        case "celsius":
            return number(value, decimals) + "\u{00B0}C"
        case "rotrpm":
            return number(value, decimals) + " rpm"
        case "short":
            return scaled(value, base: 1000, suffixes: ["", "K", "M", "B", "T"], decimals: decimals, space: false)
        default:
            return number(value, decimals)
        }
    }

    /// Without explicit decimals: one below 100, none above, and no trailing ".0".
    private static func number(_ value: Double, _ decimals: Int?) -> String {
        let places: Int = min(max(decimals ?? (abs(value) < 100 ? 1 : 0), 0), 10)
        var text: String = String(format: "%.*f", Int32(places), value)
        if decimals == nil && text.hasSuffix(".0") {
            text.removeLast(2)
        }
        if text == "-0" {
            text = "0"
        }
        return text
    }

    private static func scaled(_ value: Double, base: Double, suffixes: [String],
                               decimals: Int?, space: Bool = true) -> String {
        var amount: Double = value
        var index: Int = 0
        while abs(amount) >= base && index < suffixes.count - 1 {
            amount /= base
            index += 1
        }
        let suffix: String = suffixes[index]
        let separator: String = space && !suffix.isEmpty ? " " : ""
        return number(amount, decimals) + separator + suffix
    }

    private static func duration(_ seconds: Double, _ decimals: Int?) -> String {
        let sign: String = seconds < 0 ? "-" : ""
        let size: Double = abs(seconds)
        if size == 0 {
            return "0s"
        }
        if size < 1 {
            return sign + number(size * 1000, decimals) + "ms"
        }
        if size < 60 {
            return sign + number(size, decimals) + "s"
        }
        // Capped so that the conversion to Int cannot overflow.
        let total: Int = Int(min(size, 1e15))
        if total >= 86400 {
            return sign + "\(total / 86400)d \((total % 86400) / 3600)h"
        }
        if total >= 3600 {
            return sign + "\(total / 3600)h \((total % 3600) / 60)m"
        }
        return sign + "\(total / 60)m"
    }
}
