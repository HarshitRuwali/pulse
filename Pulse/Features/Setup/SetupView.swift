import SwiftUI

struct SetupView: View {
    var body: some View {
        NavigationStack {
            Form {
                ConnectionForm()
            }
            .navigationTitle("Connect to Grafana")
        }
    }
}

/// The connection fields and Connect button, shared by setup and Settings.
/// Must be placed inside a Form.
struct ConnectionForm: View {
    @Environment(AppModel.self) private var model

    @State private var urlText: String = ""
    @State private var token: String = ""
    @State private var hostLabel: String = "host"
    @State private var isConnecting: Bool = false
    @State private var errorMessage: String?
    @State private var connectedVersion: String?

    var body: some View {
        Section {
            TextField("grafana.example.com", text: $urlText)
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            SecureField(model.isConfigured ? "Token saved (blank keeps it)" : "Service account token", text: $token)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            LabeledContent("Host label") {
                TextField("host", text: $hostLabel)
                    .multilineTextAlignment(.trailing)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            }
        } header: {
            Text("Grafana")
        } footer: {
            if usesPlainHTTP {
                if plainHTTPAllowed {
                    Label("This address uses http. The token is sent unencrypted.", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                } else {
                    Label(GrafanaError.insecureHost.localizedDescription, systemImage: "xmark.octagon")
                        .foregroundStyle(.red)
                }
            }
        }
        .onAppear(perform: fillFromSettings)

        Section {
            Button {
                Task { await connect() }
            } label: {
                HStack {
                    Text("Connect")
                    Spacer()
                    if isConnecting {
                        ProgressView()
                    }
                }
            }
            .disabled(!canConnect)

            if let errorMessage {
                Text(errorMessage)
                    .foregroundStyle(.red)
            }
            if let connectedVersion {
                Label("Connected to Grafana \(connectedVersion)", systemImage: "checkmark.circle")
                    .foregroundStyle(.green)
            }
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text("Create a Grafana service account with the Viewer role and paste its token.")
                Text("1. In Grafana open Administration > Users and access > Service accounts.")
                Text("2. Add a service account with the role Viewer.")
                Text("3. Choose Add token and copy it.")
            }
        }
    }

    private var normalisedURL: URL? {
        var text: String = urlText.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") {
            text.removeLast()
        }
        if text.isEmpty { return nil }
        if !text.contains("://") {
            text = "https://" + text
        }
        guard let url = URL(string: text),
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = url.host(), !host.isEmpty
        else { return nil }
        return url
    }

    private var usesPlainHTTP: Bool {
        normalisedURL?.scheme?.lowercased() == "http"
    }

    private var plainHTTPAllowed: Bool {
        AppModel.allowsPlainHTTP(host: normalisedURL?.host() ?? "")
    }

    private var trimmedToken: String {
        token.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canConnect: Bool {
        guard !isConnecting, let url = normalisedURL else { return false }
        if usesPlainHTTP && !plainHTTPAllowed { return false }
        // AppModel reuses the saved token only for the same address.
        return !trimmedToken.isEmpty || model.settings?.baseURL == url
    }

    private func fillFromSettings() {
        guard urlText.isEmpty, let settings = model.settings else { return }
        urlText = settings.baseURL.absoluteString
        hostLabel = settings.hostLabel
    }

    private func connect() async {
        guard let url = normalisedURL else { return }
        isConnecting = true
        errorMessage = nil
        connectedVersion = nil
        let label: String = hostLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let version: String = try await model.connect(
                baseURL: url,
                token: trimmedToken,
                hostLabel: label.isEmpty ? "host" : label
            )
            connectedVersion = version
            token = ""
        } catch is CancellationError {
            // Signed out, or another connect took over: nothing to report.
        } catch {
            errorMessage = error.localizedDescription
        }
        isConnecting = false
    }
}

#Preview {
    SetupView()
        .environment(AppModel(preview: PreviewGrafanaAPI()))
}
