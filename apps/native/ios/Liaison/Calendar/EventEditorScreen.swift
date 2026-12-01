// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// "Edit event" and "New event": one pushed screen (never a popup). Title, All day, Start, End,
/// calendar, recurrence, video call, place, notes, guests from people search or typed emails,
/// "Send invitations", and Find a time. Save asks the scope on a recurring meeting.
struct EventEditorDestination: View {
    let app: AppModel
    let linkId: String?
    var start: Double?
    var allDay = false

    var body: some View {
        if let client = app.client?.calendar {
            EventEditorScreen(
                model: EventEditorModel(
                    client: client, linkId: linkId, defaultStart: start.map { Date(timeIntervalSince1970: $0) },
                    defaultAllDay: allDay, isOffline: app.isOffline),
                offline: app.isOffline)
        } else {
            EmptyState(title: "kernel.nav.calendar", systemImage: "calendar", id: "calendar-unavailable")
        }
    }
}

struct EventEditorScreen: View {
    @State var model: EventEditorModel
    var offline = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @FocusState private var titleFocused: Bool

    var body: some View {
        form
            .navigationTitle(Text(model.isNew ? "calendar.newEvent" : "calendar.editEvent"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(model.isNew ? "calendar.create" : "calendar.save") { Task { await model.save() } }
                        .disabled(model.saving || !model.loaded || model.gone)
                        .accessibilityIdentifier("editor-save")
                }
            }
            .task { await model.load() }
            .onChange(of: offline) { _, now in model.isOffline = now }
            .onChange(of: model.savedMessage) { _, message in
                if let message {
                    CalendarNotices.shared.saved = message
                    dismiss()
                }
            }
            .confirmationDialog(Text("calendar.scopeSaveTitle"), isPresented: $model.askScope, titleVisibility: .visible) {
                ForEach(scopes) { scope in
                    Button(CalendarText.scopeKey(scope)) { Task { await model.commit(scope: scope) } }
                        .accessibilityIdentifier("editor-scope-\(scope.rawValue)")
                }
                Button("calendar.cancel", role: .cancel) {}
            }
            .onAppear { if model.isNew { titleFocused = true } }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("event-editor")
    }

    /// One edited occurrence has no "following" (it is not a series of its own).
    private var scopes: [SeriesScope] {
        model.series == .exception ? [.occurrence, .series] : SeriesScope.allCases
    }

    @ViewBuilder
    private var form: some View {
        if model.gone {
            EmptyState(title: "calendar.eventNotFound", systemImage: "calendar.badge.exclamationmark", id: "editor-gone")
        } else if !model.loaded {
            if model.loadFailure != nil {
                ErrorState(title: "native.calendar.eventLoadFailed", id: "editor-error") { Task { await model.load() } }
            } else {
                ProgressView()
            }
        } else {
            Form {
                if let error = model.saveError {
                    Section {
                        Label { Text(verbatim: error).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.circle") }
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("editor-save-error")
                    }
                }
                Section {
                    TextField("calendar.addTitle", text: $model.title, axis: .vertical)
                        .font(.title3)
                        .focused($titleFocused)
                        .accessibilityIdentifier("editor-title")
                    if model.formError == .titleRequired {
                        Text("calendar.titleRequired").font(.footnote).foregroundStyle(.red).accessibilityIdentifier("editor-title-error")
                    }
                }
                times
                if model.showsRepeat { repeatSection }
                conference
                Section {
                    TextField("calendar.location", text: $model.location)
                        .accessibilityIdentifier("editor-location")
                    TextField("calendar.description", text: $model.details, axis: .vertical)
                        .lineLimit(3...12)
                        .accessibilityIdentifier("editor-description")
                }
                guests
                findTime
            }
            .disabled(model.saving)
        }
    }

    private var times: some View {
        Section {
            Toggle("calendar.allDay", isOn: $model.allDay).accessibilityIdentifier("editor-all-day")
            if model.allDay {
                DatePicker("calendar.start", selection: dayBinding(\.startDay), displayedComponents: .date)
                    .accessibilityIdentifier("editor-start")
                DatePicker("calendar.end", selection: dayBinding(\.endDay), displayedComponents: .date)
                    .accessibilityIdentifier("editor-end")
            } else {
                DatePicker("calendar.start", selection: startBinding, displayedComponents: [.date, .hourAndMinute])
                    .accessibilityIdentifier("editor-start")
                DatePicker("calendar.end", selection: $model.end, displayedComponents: [.date, .hourAndMinute])
                    .accessibilityIdentifier("editor-end")
            }
            if model.formError == .endBeforeStart {
                Text("calendar.endBeforeStart").font(.footnote).foregroundStyle(.red).accessibilityIdentifier("editor-end-error")
            }
            if model.isNew {
                Picker("calendar.calendarPicker", selection: $model.calendarId) {
                    ForEach(model.writableCalendars) { c in Text(verbatim: c.name).tag(c.id) }
                }
                .accessibilityIdentifier("editor-calendar")
            }
        } footer: {
            Text(verbatim: model.calendar.timeZone.localizedName(for: .generic, locale: .current) ?? model.calendar.timeZone.identifier)
        }
    }

    /// Moving the start keeps the length (as the web's form).
    private var startBinding: Binding<Date> {
        Binding(get: { model.start }, set: { next in
            let length = model.end.timeIntervalSince(model.start)
            model.start = next
            model.end = next.addingTimeInterval(max(length, 15 * 60))
        })
    }

    private func dayBinding(_ path: ReferenceWritableKeyPath<EventEditorModel, CalendarDay>) -> Binding<Date> {
        Binding(
            get: { model[keyPath: path].start(in: model.calendar) },
            set: { model[keyPath: path] = CalendarDay($0, in: model.calendar) })
    }

    private var repeatSection: some View {
        Section {
            if model.ruleKept {
                Text("calendar.recurrenceKept").font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("editor-rule-kept")
            } else {
                Picker("calendar.recurrence", selection: $model.repeatRule.freq) {
                    ForEach(RepeatDraft.Freq.allCases) { f in Text(CalendarText.repeatKey(f.rawValue)).tag(f) }
                }
                .accessibilityIdentifier("editor-repeat")
                if model.repeatRule.freq != .none {
                    Stepper(value: $model.repeatRule.interval, in: 1...99) {
                        Text(verbatim: CalendarText.recurrence(model.repeatRule.build(allDay: model.allDay, zone: model.ruleZone) ?? []) ?? "")
                    }
                    .accessibilityIdentifier("editor-repeat-interval")
                    if model.repeatRule.freq == .weekly { weekdays }
                    Picker("calendar.repeatEnds", selection: endKind) {
                        Text("native.calendar.endsNever").tag(0)
                        Text("native.calendar.endsOn").tag(1)
                        Text("native.calendar.endsAfter").tag(2)
                    }
                    .accessibilityIdentifier("editor-repeat-end")
                    switch model.repeatRule.end {
                    case .until(let day):
                        DatePicker(
                            "native.calendar.endsOn",
                            selection: Binding(get: { day.start(in: model.calendar) }, set: { model.repeatRule.end = .until(CalendarDay($0, in: model.calendar)) }),
                            displayedComponents: .date)
                    case .count(let n):
                        Stepper(value: Binding(get: { n }, set: { model.repeatRule.end = .count($0) }), in: 1...730) {
                            Text(verbatim: String.localizedStringWithFormat(NSLocalizedString("native.calendar.timesCount", comment: ""), n))
                        }
                    case .never: EmptyView()
                    }
                }
            }
        }
    }

    private var endKind: Binding<Int> {
        Binding(get: {
            switch model.repeatRule.end {
            case .never: 0
            case .until: 1
            case .count: 2
            }
        }, set: { kind in
            switch kind {
            case 1: model.repeatRule.end = .until(model.startDay.adding(days: 30, in: model.calendar))
            case 2: model.repeatRule.end = .count(10)
            default: model.repeatRule.end = .never
            }
        })
    }

    private var weekdays: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { weekdayButtons }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 72))], spacing: 6) { weekdayButtons }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("editor-weekdays")
    }

    @ViewBuilder
    private var weekdayButtons: some View {
        ForEach(RepeatDraft.weekdays, id: \.self) { code in
            let on = model.repeatRule.byDay.contains(code)
            Button {
                if on { model.repeatRule.byDay.removeAll { $0 == code } } else { model.repeatRule.byDay.append(code) }
            } label: {
                Text(LocalizedStringKey("native.calendar.weekday.\(code)")).font(.footnote).frame(minWidth: 36, minHeight: 32)
            }
            .buttonStyle(.bordered)
            .tint(on ? LiaisonColor.accent : .secondary)
            .accessibilityAddTraits(on ? .isSelected : [])
            .accessibilityIdentifier("editor-weekday-\(code)")
        }
    }

    private var conference: some View {
        Section {
            Toggle("calendar.addMeet", isOn: Binding(get: { model.meet }, set: { model.meet = $0; if $0 { model.liaisonCall = false } }))
                .accessibilityIdentifier("editor-meet")
            if model.isNew {
                Toggle("calendar.addLiaisonCall", isOn: Binding(get: { model.liaisonCall }, set: { model.liaisonCall = $0; if $0 { model.meet = false } }))
                    .accessibilityIdentifier("editor-liaison-call")
            }
        }
    }

    private var guests: some View {
        Section {
            if model.guestsEditable {
                HStack {
                    TextField("calendar.attendeesPlaceholder", text: Binding(get: { model.attendeeText }, set: { model.searchAttendees($0) }))
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { model.addAttendees(model.attendeeText) }
                        .accessibilityIdentifier("editor-attendee-input")
                    Button("calendar.addAttendee") { model.addAttendees(model.attendeeText) }
                        .disabled(model.attendeeText.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityIdentifier("editor-attendee-add")
                }
                if let error = model.attendeeError {
                    Text(verbatim: error).font(.footnote).foregroundStyle(.red).accessibilityIdentifier("editor-attendee-error")
                }
                ForEach(model.suggestions) { s in
                    Button { model.addAttendees(s.email) } label: {
                        VStack(alignment: .leading) {
                            Text(verbatim: s.name)
                            Text(verbatim: s.email).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("editor-suggestion-\(s.email)")
                }
            } else {
                Text("calendar.attendeesReadOnly").font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("editor-attendees-readonly")
            }
            ForEach(model.shownAttendees, id: \.self) { email in
                HStack {
                    Text(verbatim: email)
                    Spacer()
                    if model.guestsEditable {
                        Button { model.removeAttendee(email) } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                            .buttonStyle(.plain)
                            .accessibilityLabel(Text(verbatim: String(format: String(localized: "calendar.removeAttendee"), email)))
                            .accessibilityIdentifier("editor-attendee-remove-\(email)")
                    }
                }
            }
            if !model.shownAttendees.isEmpty {
                Toggle("calendar.sendInvitations", isOn: Binding(get: { model.invitesOn }, set: { model.sendInvitations = $0 })).accessibilityIdentifier("editor-send-invitations")
            }
        } header: {
            Text("calendar.attendees")
        }
    }

    private var findTime: some View {
        Section {
            Button { Task { await model.findTimes() } } label: { Label("calendar.findTime", systemImage: "clock.badge.checkmark") }
                .accessibilityIdentifier("editor-find-time")
            switch model.findTime {
            case .idle: EmptyView()
            case .loading:
                Label { Text("calendar.findTimeLoading") } icon: { ProgressView() }.accessibilityIdentifier("editor-find-time-loading")
            case .failed(let message):
                Text(verbatim: message).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("editor-find-time-error")
            case .loaded(let result):
                if result.noAccount {
                    Text("calendar.findTimeNoAccount").font(.footnote).foregroundStyle(.secondary)
                } else if result.consentNeeded {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("calendar.findTimeConsent").font(.footnote).foregroundStyle(.secondary)
                        Button("calendar.findTimeAllow") {
                            // The extra Google permission is granted in the system browser (D15).
                            if let origin = model.client.serverOrigin, let url = URL(string: origin + "/settings/apps/calendar") { openURL(url) }
                        }
                        .accessibilityIdentifier("editor-find-time-allow")
                    }
                    .accessibilityIdentifier("editor-find-time-consent")
                }
                if result.slots.isEmpty {
                    Text("calendar.findTimeNone").font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("editor-find-time-none")
                } else {
                    Text("calendar.findTimeSlots").font(.footnote.weight(.semibold))
                    ForEach(result.slots) { slot in
                        Button { model.pick(slot) } label: { Text(verbatim: slotText(slot)) }
                            .accessibilityIdentifier("editor-slot-\(Int(slot.start.timeIntervalSince1970))")
                    }
                }
                if !result.unknown.isEmpty {
                    Text(verbatim: String(format: String(localized: "calendar.findTimeUnknown"), result.unknown.formatted(.list(type: .and))))
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func slotText(_ slot: FreeSlot) -> String {
        var day = Date.FormatStyle(timeZone: model.calendar.timeZone).weekday(.wide).day().month(.wide)
        day.calendar = model.calendar
        var time = Date.FormatStyle(timeZone: model.calendar.timeZone).hour().minute()
        time.calendar = model.calendar
        return "\(slot.start.formatted(day)), \(slot.start.formatted(time)) – \(slot.end.formatted(time))"
    }
}
