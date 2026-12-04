// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Manifest text: the catalog string behind its key, else the manifest's English text.
enum SettingsText {
    static func of(_ key: String?, _ fallback: String) -> String {
        guard let key else { return fallback }
        return catalog(key) ?? fallback
    }

    /// The app's string behind a catalog [key] in [bundle]'s language (keys.json), or nil.
    static func catalog(_ key: String, bundle: Bundle = .main) -> String? {
        let found = bundle.localizedString(forKey: key, value: "\u{1}", table: nil)
        return found == "\u{1}" ? nil : found
    }

    static func label(_ f: SettingsField) -> String { of(f.labelKey, f.label) }
    static func help(_ f: SettingsField) -> String? { f.help.map { of(f.helpKey, $0) } }
    static func option(_ o: SettingsOption) -> String { of(o.labelKey, o.label) }
}

/// A date as the settings store it (`2026-12-24`), read and written in UTC so no zone shifts the day.
enum SettingsDay {
    static let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    static func date(_ text: String?) -> Date? {
        guard let text else { return nil }
        let parts = text.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return utc.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    static func text(_ date: Date) -> String {
        let c = utc.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// A stored day as the reader's locale writes it (`24 Dec 2026`).
    static func display(_ text: String) -> String {
        guard let d = date(text) else { return text }
        return d.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: utc.timeZone))
    }

    /// `HH:mm` as a time of day (UTC reference day) and back.
    static func time(_ text: String) -> Date {
        let p = text.split(separator: ":").compactMap { Int($0) }
        return utc.date(from: DateComponents(year: 2000, month: 1, day: 1, hour: p.first ?? 9, minute: p.count > 1 ? p[1] : 0)) ?? .now
    }

    static func timeText(_ date: Date) -> String {
        let c = utc.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
}

/// A field's save state, under its control: calm text, Retry on a failure.
struct FieldStateLine: View {
    let state: SettingsFieldState?
    var readError: SettingsFailure?
    let id: String
    var retry: (() -> Void)?

    var body: some View {
        if let readError, readError.code == "pending" {
            stateLabel("kernel.settingsPage.waitingApproval", "hourglass")
        } else if let readError {
            Text(String(format: String(localized: "kernel.settingsPage.fieldUnavailable"), readError.text))
                .font(.footnote).foregroundStyle(.secondary)
                .accessibilityIdentifier("\(id)-unavailable")
        }
        switch state {
        case .saving?: stateLabel("kernel.settingsPage.saving", "arrow.triangle.2.circlepath")
        case .saved?: stateLabel("kernel.settingsPage.saved", "checkmark")
        case .pending?: stateLabel("kernel.settingsPage.waitingApproval", "hourglass")
        case .failed(let message)?:
            VStack(alignment: .leading, spacing: 4) {
                Label {
                    Text(verbatim: String(format: String(localized: "native.appSettings.saveFailed"), message))
                } icon: {
                    Image(systemName: "exclamationmark.circle")
                }
                .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                if let retry {
                    Button("kernel.settingsPage.retry", action: retry).font(.footnote)
                        .accessibilityIdentifier("\(id)-retry")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("\(id)-state")
        case nil: EmptyView()
        }
    }

    private func stateLabel(_ key: LocalizedStringKey, _ image: String) -> some View {
        Label(key, systemImage: image).font(.footnote).foregroundStyle(.secondary)
            .accessibilityIdentifier("\(id)-state")
    }
}

/// One declarative field: its control, help and save state. `commit` is called when an edit is done
/// (a text when editing ends, a switch at once).
struct SettingsFieldRow: View {
    let field: SettingsField
    let value: JSONValue?
    let state: SettingsFieldState?
    var readError: SettingsFailure?
    var options: [SettingsOption] = []
    let id: String
    let commit: (JSONValue) -> Void
    var retry: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            control
            if let help = SettingsText.help(field) {
                Text(verbatim: help).font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            FieldStateLine(state: state, readError: readError, id: id, retry: retry)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    @ViewBuilder private var control: some View {
        let label = SettingsText.label(field)
        switch field.type {
        case .toggle:
            Toggle(isOn: Binding(get: { value?.bool ?? false }, set: { commit(.bool($0)) })) { Text(verbatim: label) }
                .accessibilityIdentifier("\(id)-control")
        case .text, .url, .email:
            CommitTextField(label: label, text: value?.string ?? "", kind: field.type, id: "\(id)-control") { commit(.string($0)) }
        case .textarea:
            CommitTextField(label: label, text: value?.string ?? "", kind: .textarea, id: "\(id)-control") { commit(.string($0)) }
        case .number:
            CommitTextField(label: label, text: value?.double.map(Self.number) ?? "", kind: .number, id: "\(id)-control") { text in
                let t = text.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces)
                commit(t.isEmpty ? .null : Double(t).map(JSONValue.number) ?? .string(t))
            }
        case .select:
            Picker(selection: Binding(get: { value ?? .null }, set: { commit($0) })) {
                Text("kernel.settingsPage.choose").tag(JSONValue.null)
                ForEach(allOptions) { o in Text(verbatim: SettingsText.option(o)).tag(o.value) }
            } label: { Text(verbatim: label) }
            .pickerStyle(.menu)
            .accessibilityIdentifier("\(id)-control")
        case .multiselect:
            NavigationLink {
                MultiSelectScreen(title: label, options: allOptions, selected: value?.array ?? [], id: id) { commit(.array($0)) }
            } label: {
                LabeledContent(label) {
                    Text(verbatim: (value?.array ?? []).compactMap { v in allOptions.first { $0.value == v }.map(SettingsText.option) }
                        .formatted(.list(type: .and)))
                }
            }
            .accessibilityIdentifier("\(id)-control")
        case .date:
            DayPickerRow(label: label, day: value?.string, id: "\(id)-control") { commit($0.map(JSONValue.string) ?? .null) }
        case .dates:
            DatesEditor(label: label, value: value?.array ?? [], id: id) { commit(.array($0)) }
        case .duration:
            DurationEditor(label: label, seconds: value?.double, id: id) { commit($0.map(JSONValue.number) ?? .null) }
        case .schedule:
            ScheduleEditor(label: label, value: value, id: id) { commit($0) }
        }
    }

    private var allOptions: [SettingsOption] { field.options + options }

    static func number(_ n: Double) -> String { n.rounded() == n && abs(n) < 1e15 ? String(Int(n)) : String(n) }
}

/// A text field that saves when editing ends (return, focus lost), never per keystroke.
struct CommitTextField: View {
    let label: String
    let text: String
    let kind: SettingsFieldType
    let id: String
    var showsLabel = true
    let commit: (String) -> Void
    @State private var draft: String?
    @FocusState private var focused: Bool
    @Environment(\.settingsLiveCommit) private var live

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if showsLabel { Text(verbatim: label).font(.subheadline) }
            TextField(text: Binding(get: { draft ?? text }, set: { draft = $0; if live { commit($0) } }),
                      axis: kind == .textarea ? .vertical : .horizontal) {
                Text(verbatim: label)
            }
            .lineLimit(kind == .textarea ? 3...10 : 1...1)
            .keyboardType(keyboard)
            .textInputAutocapitalization(kind == .text || kind == .textarea ? .sentences : .never)
            .autocorrectionDisabled(kind == .url || kind == .email)
            .textContentType(kind == .email ? .emailAddress : kind == .url ? .URL : nil)
            .focused($focused)
            .onSubmit(finish)
            .onChange(of: focused) { _, now in if !now { finish() } }
            .accessibilityIdentifier(id)
        }
    }

    private var keyboard: UIKeyboardType {
        switch kind {
        case .number: .decimalPad
        case .email: .emailAddress
        case .url: .URL
        default: .default
        }
    }

    private func finish() {
        guard let d = draft else { return }
        draft = nil
        if d != text { commit(d) }
    }
}

/// One day (or none).
struct DayPickerRow: View {
    let label: String
    let day: String?
    let id: String
    let commit: (String?) -> Void

    var body: some View {
        if let d = SettingsDay.date(day) {
            DatePicker(selection: Binding(get: { d }, set: { commit(SettingsDay.text($0)) }), displayedComponents: .date) {
                Text(verbatim: label)
            }
            .environment(\.timeZone, SettingsDay.utc.timeZone)
            .accessibilityIdentifier(id)
        } else {
            LabeledContent(label) {
                Button("kernel.settingsPage.add") { commit(SettingsDay.text(.now)) }.accessibilityIdentifier("\(id)-set")
            }
        }
    }
}

/// Named dates (holidays): a row per date with Remove, and an add row.
struct DatesEditor: View {
    let label: String
    let value: [JSONValue]
    let id: String
    let commit: ([JSONValue]) -> Void
    @State private var newDate = Date.now
    @State private var newName = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: label).font(.subheadline)
            let days = value.filter { $0.text("date") != nil }
            if days.isEmpty {
                Text("kernel.settingsPage.noDates").font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(Array(days.enumerated()), id: \.offset) { index, d in
                HStack {
                    VStack(alignment: .leading) {
                        Text(verbatim: SettingsDay.display(d.text("date") ?? ""))
                        if let name = d.text("label") { Text(verbatim: name).font(.footnote).foregroundStyle(.secondary) }
                    }
                    Spacer()
                    Button(role: .destructive) {
                        var next = days
                        next.remove(at: index)
                        commit(next)
                    } label: {
                        Image(systemName: "minus.circle").accessibilityLabel(Text("kernel.settingsPage.remove"))
                    }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("\(id)-remove-\(index)")
                }
            }
            DatePicker(selection: $newDate, displayedComponents: .date) { Text("kernel.settingsPage.newDate") }
                .environment(\.timeZone, SettingsDay.utc.timeZone)
                .accessibilityIdentifier("\(id)-new-date")
            TextField(text: $newName) { Text("kernel.settingsPage.newDateLabel") }
                .accessibilityIdentifier("\(id)-new-name")
            Button("kernel.settingsPage.add") {
                let name = newName.trimmingCharacters(in: .whitespaces)
                guard !name.isEmpty else { return }
                commit(days + [.object(["date": .string(SettingsDay.text(newDate)), "label": .string(name)])])
                newName = ""
            }
            .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
            .buttonStyle(.borderless)
            .accessibilityIdentifier("\(id)-add")
        }
    }
}

/// A duration in seconds, typed as a count of minutes, hours or days.
struct DurationEditor: View {
    enum Unit: Int, CaseIterable, Identifiable {
        case minutes = 60, hours = 3600, days = 86400
        var id: Int { rawValue }
        var key: LocalizedStringKey {
            switch self {
            case .minutes: "kernel.settingsPage.unit.minutes"
            case .hours: "kernel.settingsPage.unit.hours"
            case .days: "kernel.settingsPage.unit.days"
            }
        }
        static func of(_ seconds: Double?) -> Unit {
            guard let s = seconds, s > 0 else { return .minutes }
            if s.truncatingRemainder(dividingBy: 86400) == 0 { return .days }
            if s.truncatingRemainder(dividingBy: 3600) == 0 { return .hours }
            return .minutes
        }
    }

    let label: String
    let seconds: Double?
    let id: String
    let commit: (Double?) -> Void
    @State private var unitChoice: Unit?

    var body: some View {
        let unit = unitChoice ?? Unit.of(seconds)
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: label).font(.subheadline)
            HStack {
                CommitTextField(
                    label: label, text: seconds.map { SettingsFieldRow.number($0 / Double(unit.rawValue)) } ?? "",
                    kind: .number, id: "\(id)-count", showsLabel: false
                ) { text in
                    let t = text.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces)
                    if t.isEmpty { commit(nil) } else if let n = Double(t), n >= 0 { commit((n * Double(unit.rawValue)).rounded()) }
                }
                Picker(selection: Binding(get: { unit }, set: { u in
                    unitChoice = u
                    if let s = seconds { commit((s / Double(unit.rawValue) * Double(u.rawValue)).rounded()) }
                })) {
                    ForEach(Unit.allCases) { Text($0.key).tag($0) }
                } label: { Text("kernel.settingsPage.durationUnit") }
                .pickerStyle(.menu)
                .labelsHidden()
                .accessibilityIdentifier("\(id)-unit")
            }
        }
    }
}

/// Weekly hours: per day open or closed, with its opening window.
struct ScheduleEditor: View {
    static let days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
    let label: String
    let value: JSONValue?
    let id: String
    let commit: (JSONValue) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: label).font(.subheadline)
            ForEach(Self.days, id: \.self) { day in
                let window = windows(day).first
                VStack(alignment: .leading, spacing: 4) {
                    Toggle(isOn: Binding(get: { window != nil }, set: { open in
                        set(day, open ? [["09:00", "18:00"]] : [])
                    })) {
                        Text(verbatim: SettingsText.of("kernel.settingsPage.day.\(day)", day))
                    }
                    .accessibilityIdentifier("\(id)-\(day)")
                    if let window {
                        HStack {
                            DatePicker(selection: Binding(get: { SettingsDay.time(window[0]) }, set: {
                                set(day, [[SettingsDay.timeText($0), window[1]]] + windows(day).dropFirst())
                            }), displayedComponents: .hourAndMinute) { Text("kernel.settingsPage.opens") }
                            DatePicker(selection: Binding(get: { SettingsDay.time(window[1]) }, set: {
                                set(day, [[window[0], SettingsDay.timeText($0)]] + windows(day).dropFirst())
                            }), displayedComponents: .hourAndMinute) { Text("kernel.settingsPage.closes") }
                        }
                        .environment(\.timeZone, SettingsDay.utc.timeZone)
                        .font(.footnote)
                    } else {
                        Text("kernel.settingsPage.closed").font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func windows(_ day: String) -> [[String]] {
        (value?[day]?.array ?? []).compactMap { w in
            guard let a = w.array, a.count == 2, let o = a[0].string, let c = a[1].string else { return nil }
            return [o, c]
        }
    }

    private func set(_ day: String, _ windows: [[String]]) {
        var all: [String: JSONValue] = [:]
        for d in Self.days { all[d] = .array(self.windows(d).map { .array($0.map(JSONValue.string)) }) }
        all[day] = .array(windows.map { .array($0.map(JSONValue.string)) })
        commit(.object(all))
    }
}

/// A multiselect's options, one checkmark each; every tap saves.
struct MultiSelectScreen: View {
    let title: String
    let options: [SettingsOption]
    @State var selected: [JSONValue]
    let id: String
    let commit: ([JSONValue]) -> Void

    init(title: String, options: [SettingsOption], selected: [JSONValue], id: String, commit: @escaping ([JSONValue]) -> Void) {
        self.title = title
        self.options = options
        _selected = State(initialValue: selected)
        self.id = id
        self.commit = commit
    }

    var body: some View {
        List(options) { o in
            Button {
                if let i = selected.firstIndex(of: o.value) { selected.remove(at: i) } else { selected.append(o.value) }
                commit(selected)
            } label: {
                HStack {
                    Text(verbatim: SettingsText.option(o)).foregroundStyle(.primary)
                    Spacer()
                    if selected.contains(o.value) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                }
            }
            .accessibilityIdentifier("\(id)-option-\(o.id)")
            .accessibilityAddTraits(selected.contains(o.value) ? .isSelected : [])
        }
        .navigationTitle(Text(verbatim: title))
    }
}

/// In a create or edit form every keystroke is kept (the form's Done reads it), not only when
/// editing ends.
private struct SettingsLiveCommitKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var settingsLiveCommit: Bool {
        get { self[SettingsLiveCommitKey.self] }
        set { self[SettingsLiveCommitKey.self] = newValue }
    }
}
