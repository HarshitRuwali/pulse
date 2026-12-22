import SwiftUI

/// Inline error message with an optional retry button.
struct ErrorBanner: View {
    private let error: Error
    private let retry: (() -> Void)?

    init(_ error: Error, retry: (() -> Void)?) {
        self.error = error
        self.retry = retry
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(error.localizedDescription)
                .font(.footnote)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let retry {
                Button("Retry", action: retry)
                    .font(.footnote.bold())
                    .buttonStyle(.borderless)
            }
        }
        .padding(12)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
    }
}

/// Placeholder for a screen or section with nothing to show.
struct EmptyHint: View {
    private let title: String
    private let systemImage: String
    private let message: String

    init(_ title: String, systemImage: String, message: String) {
        self.title = title
        self.systemImage = systemImage
        self.message = message
    }

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: systemImage)
        } description: {
            Text(message)
        }
    }
}

#Preview {
    VStack {
        ErrorBanner(GrafanaError.unauthorized, retry: {})
        EmptyHint("Nothing here", systemImage: "tray", message: "There is no data yet.")
    }
    .padding()
}
