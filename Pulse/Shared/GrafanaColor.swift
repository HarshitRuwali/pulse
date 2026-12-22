import SwiftUI

/// Maps Grafana colour names and hex strings to SwiftUI colours.
enum GrafanaColor {
    static func color(_ name: String) -> Color {
        var key: String = name.trimmingCharacters(in: .whitespaces).lowercased()
        if key.hasPrefix("#") {
            return hexColor(String(key.dropFirst())) ?? .secondary
        }

        // Shade prefixes: "dark-red", "semi-dark-red", "light-red", "super-light-red".
        var brightness: Double = 0
        var opacity: Double = 1
        if key.hasPrefix("super-light-") {
            key = String(key.dropFirst("super-light-".count))
            opacity = 0.5
        } else if key.hasPrefix("semi-dark-") {
            key = String(key.dropFirst("semi-dark-".count))
            brightness = -0.1
        } else if key.hasPrefix("light-") {
            key = String(key.dropFirst("light-".count))
            opacity = 0.75
        } else if key.hasPrefix("dark-") {
            key = String(key.dropFirst("dark-".count))
            brightness = -0.2
        }

        guard let base: Color = namedColor(key) else { return .secondary }
        if brightness != 0 {
            return shade(base, by: brightness)
        }
        return opacity < 1 ? base.opacity(opacity) : base
    }

    private static func namedColor(_ name: String) -> Color? {
        switch name {
        case "green": return .green
        case "red": return .red
        case "yellow": return .yellow
        case "orange": return .orange
        case "blue": return .blue
        case "purple": return .purple
        case "pink": return .pink
        case "cyan": return .cyan
        case "teal": return .teal
        case "gray", "grey": return .gray
        case "white": return .white
        case "black": return .black
        case "text": return .primary
        default: return nil
        }
    }

    private static func shade(_ color: Color, by amount: Double) -> Color {
        let source: UIColor = UIColor(color)
        let dynamic: UIColor = UIColor { traits in
            let resolved: UIColor = source.resolvedColor(with: traits)
            var hue: CGFloat = 0
            var saturation: CGFloat = 0
            var value: CGFloat = 0
            var alpha: CGFloat = 0
            guard resolved.getHue(&hue, saturation: &saturation, brightness: &value, alpha: &alpha) else {
                return resolved
            }
            let adjusted: CGFloat = min(max(value + CGFloat(amount), 0), 1)
            return UIColor(hue: hue, saturation: saturation, brightness: adjusted, alpha: alpha)
        }
        return Color(uiColor: dynamic)
    }

    /// Accepts RGB, RRGGBB and RRGGBBAA (without the leading #).
    private static func hexColor(_ hex: String) -> Color? {
        var digits: String = hex
        if digits.count == 3 {
            digits = digits.map { "\($0)\($0)" }.joined()
        }
        guard digits.count == 6 || digits.count == 8,
              digits.allSatisfy({ $0.isHexDigit }),
              let raw: UInt64 = UInt64(digits, radix: 16) else { return nil }
        let rgba: UInt64 = digits.count == 6 ? (raw << 8) | 0xFF : raw
        let red: Double = Double((rgba >> 24) & 0xFF) / 255
        let green: Double = Double((rgba >> 16) & 0xFF) / 255
        let blue: Double = Double((rgba >> 8) & 0xFF) / 255
        let alpha: Double = Double(rgba & 0xFF) / 255
        return Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha)
    }
}
