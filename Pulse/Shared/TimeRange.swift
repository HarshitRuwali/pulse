import SwiftUI

/// The selectable chart windows.
enum TimeRange: String, CaseIterable, Identifiable {
    case hour1 = "1h"
    case hours6 = "6h"
    case hours24 = "24h"
    case days7 = "7d"

    var id: String { rawValue }

    /// Length of the window.
    var seconds: TimeInterval {
        switch self {
        case .hour1: return 3_600
        case .hours6: return 21_600
        case .hours24: return 86_400
        case .days7: return 604_800
        }
    }

    /// Query resolution, chosen to give roughly 120 to 340 points.
    var step: TimeInterval {
        switch self {
        case .hour1: return 30
        case .hours6: return 120
        case .hours24: return 300
        case .days7: return 1_800
        }
    }
}

struct TimeRangePicker: View {
    @Binding private var selection: TimeRange

    init(selection: Binding<TimeRange>) {
        self._selection = selection
    }

    var body: some View {
        Picker("Range", selection: $selection) {
            ForEach(TimeRange.allCases) { range in
                Text(range.rawValue).tag(range)
            }
        }
        .pickerStyle(.segmented)
    }
}
