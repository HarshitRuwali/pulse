import Foundation

/// Pure text substitution for Grafana dashboard variables and legends.
enum TemplateEngine {
    private static let allValue: String = "$__all"

    /// Replaces $var, ${var}, ${var:format} and [[var]]. Unknown names are left as written.
    static func substitute(
        _ expr: String,
        variables: [TemplateVariable],
        range: TimeRange,
        step: TimeInterval
    ) -> String {
        let pattern: String = #"\$\{(\w+)(?::(\w+))?\}|\[\[(\w+)(?::(\w+))?\]\]|\$(\w+)"#
        return replace(expr, pattern: pattern) { groups in
            let name: String = groups[1] ?? groups[3] ?? groups[5] ?? ""
            let format: String? = groups[2] ?? groups[4]
            if let builtIn = builtInValue(name, range: range, step: step) {
                return builtIn
            }
            guard let variable = variables.first(where: { $0.name == name }) else {
                return groups[0] ?? ""
            }
            return value(of: variable, format: format)
        }
    }

    /// Turns "{{host}} rx" into text using the series labels. Nil when there is
    /// no usable format, so the caller can keep its own name.
    static func legend(_ format: String?, labels: [String: String]) -> String? {
        guard let format, !format.isEmpty, format != "__auto" else { return nil }
        let result: String = replace(format, pattern: #"\{\{\s*([^\{\}\s]+)\s*\}\}"#) { groups in
            labels[groups[1] ?? ""] ?? ""
        }
        let trimmed: String = result.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func builtInValue(_ name: String, range: TimeRange, step: TimeInterval) -> String? {
        let stepSeconds: Int = max(Int(step), 1)
        let rangeSeconds: Int = Int(range.seconds)
        switch name {
        case "__rate_interval": return "\(max(stepSeconds * 4, 60))s"
        case "__interval": return "\(stepSeconds)s"
        case "__interval_ms": return "\(stepSeconds * 1000)"
        case "__range": return "\(rangeSeconds)s"
        case "__range_s": return "\(rangeSeconds)"
        case "__range_ms": return "\(rangeSeconds * 1000)"
        default: return nil
        }
    }

    private static func value(of variable: TemplateVariable, format: String?) -> String {
        let isAll: Bool = variable.current.isEmpty || variable.current.contains(allValue)
        let chosen: [String] = (isAll ? variable.options : variable.current).filter { $0 != allValue }
        if chosen.isEmpty { return ".*" }
        if !isAll && chosen.count == 1 {
            return format == "regex" ? regexLiteral(chosen[0]) : chosen[0]
        }
        let escaped: [String] = chosen.map { regexLiteral($0) }
        return "(" + escaped.joined(separator: "|") + ")"
    }

    /// Regex escaped, then escaped again for the quoted PromQL string it sits in.
    private static func regexLiteral(_ value: String) -> String {
        let quoted: String = GrafanaClient.promString(GrafanaClient.regexEscape(value))
        return String(quoted.dropFirst().dropLast())
    }

    /// Single pass regex replacement. groups[0] is the whole match.
    private static func replace(
        _ text: String,
        pattern: String,
        with transform: ([String?]) -> String
    ) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
        let source: NSString = text as NSString
        var result: String = ""
        var end: Int = 0
        for match in regex.matches(in: text, range: NSRange(location: 0, length: source.length)) {
            result += source.substring(with: NSRange(location: end, length: match.range.location - end))
            var groups: [String?] = []
            for index in 0..<match.numberOfRanges {
                let range: NSRange = match.range(at: index)
                groups.append(range.location == NSNotFound ? nil : source.substring(with: range))
            }
            result += transform(groups)
            end = match.range.location + match.range.length
        }
        result += source.substring(from: end)
        return result
    }
}
