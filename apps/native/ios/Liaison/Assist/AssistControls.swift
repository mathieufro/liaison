// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The mic, immediately left of Send (shown only when the server offers dictation).
struct MicButton: View {
    let assist: ComposerAssist
    let size: CGFloat

    var body: some View {
        Button {
            Task { await assist.startDictation() }
        } label: {
            Image(systemName: "mic")
                .font(.body.weight(.semibold))
                .frame(width: size, height: size)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .accessibilityLabel(Text("kernel.dictation.start"))
        .accessibilityIdentifier("dictation.mic")
    }
}

/// The magic wand ("Fix spelling & grammar") in the field's controls.
struct WandButton: View {
    let assist: ComposerAssist
    let size: CGFloat
    let enabled: Bool

    var body: some View {
        Button {
            Task { await assist.proofread() }
        } label: {
            Group {
                if assist.proofreading {
                    ProgressView()
                } else {
                    Image(systemName: "wand.and.stars").foregroundStyle(.secondary)
                }
            }
            .frame(width: size, height: size)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled || assist.proofreading)
        .accessibilityLabel(Text("kernel.magicWand"))
        .accessibilityIdentifier("composer.wand")
    }
}

/// While dictating, the composer line becomes the recorder: Discard, the red dot with the
/// timer, a live waveform and "Stop and insert" where Send was; then "Transcribing…" with
/// the waveform frozen; errors in words with Dismiss.
struct RecorderLine: View {
    let assist: ComposerAssist
    let size: CGFloat

    private var dictation: DictationController { assist.dictation }

    var body: some View {
        HStack(spacing: 10) {
            switch dictation.state {
            case .requesting:
                Text("kernel.dictation.requesting")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: size, alignment: .leading)
                    .accessibilityIdentifier("dictation.requesting")
            case .recording(let elapsed, let levels):
                discardButton
                Circle().fill(.red).frame(width: 10, height: 10).accessibilityHidden(true)
                Text(verbatim: Self.timer(elapsed))
                    .font(.subheadline.monospacedDigit())
                    .accessibilityIdentifier("dictation.timer")
                Waveform(levels: levels)
                stopButton
            case .transcribing(let levels):
                discardButton
                VStack(alignment: .leading, spacing: 2) {
                    Text("kernel.dictation.transcribing").font(.subheadline)
                    if dictation.capped {
                        Text("kernel.dictation.autoStopped").font(.caption).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityIdentifier("dictation.transcribing")
                Waveform(levels: levels).opacity(0.5)
            case .failed(let error):
                Text(verbatim: error.message)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("dictation.error")
                if error == .permission {
                    Button("native.settings.openSystemSettings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                    .font(.subheadline)
                    .accessibilityIdentifier("dictation.settings")
                }
                Button("kernel.dictation.dismiss") { dictation.dismiss() }
                    .font(.subheadline.weight(.medium))
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("dictation.dismiss")
            case .idle:
                EmptyView()
            }
        }
        .padding(.horizontal, 8)
        .frame(minHeight: size)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: min(size / 2, 28), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("dictation.recorder")
    }

    private var discardButton: some View {
        Button {
            dictation.discard()
        } label: {
            Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: size, height: size)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("kernel.dictation.discard"))
        .accessibilityIdentifier("dictation.discard")
    }

    private var stopButton: some View {
        Button {
            dictation.stop()
        } label: {
            Image(systemName: "stop.fill")
                .font(.body.weight(.bold))
                .foregroundStyle(.white)
                .frame(width: size, height: size)
        }
        .buttonStyle(.glassProminent)
        .buttonBorderShape(.circle)
        .tint(.red)
        .accessibilityLabel(Text("kernel.dictation.stop"))
        .accessibilityIdentifier("dictation.stop")
    }

    static func timer(_ d: Duration) -> String {
        let seconds = Int(d.components.seconds)
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }
}

/// The live level bars of a take.
struct Waveform: View {
    let levels: [Float]

    var body: some View {
        HStack(alignment: .center, spacing: 2) {
            ForEach(Array(levels.suffix(DictationController.wavePoints).enumerated()), id: \.offset) { _, level in
                Capsule()
                    .fill(.secondary)
                    .frame(width: 2.5, height: max(3, CGFloat(level) * 26))
            }
        }
        .frame(maxWidth: .infinity, minHeight: 28, alignment: .trailing)
        .clipped()
        .accessibilityHidden(true)
    }
}
