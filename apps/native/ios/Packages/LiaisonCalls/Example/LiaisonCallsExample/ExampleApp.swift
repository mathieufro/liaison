// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Example host's one screen: sign in, the VoIP status, an outgoing call by
// thread id, the call controls, the engine's log. Developer tool, English only:
// every copy line carries a native-i18n-ignore (scripts/native-hardcoded-strings.ts).
import LiaisonCalls
import SwiftUI

@main
struct LiaisonCallsExampleApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup { ExampleView(host: Host.shared, engine: Host.shared.engine) }
    }
}

struct ExampleView: View {
    @ObservedObject var host: Host
    @ObservedObject var engine: CallsEngine
    @AppStorage("example.server") private var serverField = "https://"
    @AppStorage("example.email") private var email = ""
    @State private var password = ""
    @AppStorage("example.thread") private var threadId = ""

    var body: some View {
        NavigationStack {
            Form {
                if let server = host.server {
                    Section {
                        LabeledContent("Server", value: server) // native-i18n-ignore: Example host
                        LabeledContent("Alert", value: host.alertStatus) // native-i18n-ignore: Example host
                        LabeledContent("VoIP", value: host.voipStatus) // native-i18n-ignore: Example host
                        LabeledContent("Microphone", value: CallsEngine.micPermission) // native-i18n-ignore: Example host
                        Button("Sign out", role: .destructive) { Task { await host.signOut() } } // native-i18n-ignore: Example host
                    }
                    Section("Call a thread") { // native-i18n-ignore: Example host
                        TextField("Thread id", text: $threadId) // native-i18n-ignore: Example host
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button("Call") { Task { await host.call(threadId: threadId) } } // native-i18n-ignore: Example host
                            .disabled(threadId.count < 36)
                    }
                } else {
                    Section("Sign in") { // native-i18n-ignore: Example host
                        TextField("Server", text: $serverField) // native-i18n-ignore: Example host
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        TextField("Email", text: $email) // native-i18n-ignore: Example host
                            .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                        SecureField("Password", text: $password) // native-i18n-ignore: Example host
                        Button("Sign in") { // native-i18n-ignore: Example host
                            Task { await host.signIn(server: serverField, email: email, password: password) }
                        }
                    }
                }
                if let error = host.error {
                    Section { Text(verbatim: error).foregroundStyle(.red) }
                }
                ForEach(engine.calls) { call in
                    Section(call.title) {
                        LabeledContent("Phase", value: call.phase.rawValue) // native-i18n-ignore: Example host
                        LabeledContent("Transcript", value: call.recorder) // native-i18n-ignore: Example host
                        HStack {
                            Button(call.micEnabled ? "Mute" : "Unmute") { engine.setMuted(callId: call.callId, call.micEnabled) } // native-i18n-ignore: Example host
                            Spacer()
                            Button(call.speaker ? "Receiver" : "Speaker") { engine.setSpeaker(callId: call.callId, !call.speaker) } // native-i18n-ignore: Example host
                            Spacer()
                            Button(call.cameraEnabled ? "Camera off" : "Camera") { engine.setCamera(callId: call.callId, !call.cameraEnabled) } // native-i18n-ignore: Example host
                            Spacer()
                            Button("End", role: .destructive) { engine.end(callId: call.callId) } // native-i18n-ignore: Example host
                        }
                        .buttonStyle(.borderless)
                    }
                }
                Section("Log") { // native-i18n-ignore: Example host
                    ForEach(Array(host.log.enumerated()), id: \.offset) { _, line in
                        Text(verbatim: line).font(.caption.monospaced())
                    }
                }
            }
            .navigationTitle("Calls engine") // native-i18n-ignore: Example host
        }
    }
}
