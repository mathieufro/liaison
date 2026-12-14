// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// One event (`/calendar/event/<id>`), pushed over the calendar: its times in the device's
/// zone (and the event's own zone when it differs), calendar, recurrence, place, notes, the
/// video link, the guests and their answers; Going? for a guest; Edit and Delete for whoever
/// may change it.
struct EventDestination: View {
    let app: AppModel
    let linkId: String

    var body: some View {
        if let client = app.client?.calendar {
            EventScreen(model: EventModel(client: client, linkId: linkId, isOffline: app.isOffline), offline: app.isOffline) { destination in
                app.setPath(app.path(for: app.selectedTab) + [destination], for: app.selectedTab)
            }
        } else {
            EmptyState(title: "kernel.nav.calendar", systemImage: "calendar", id: "calendar-unavailable")
        }
    }
}

struct EventScreen: View {
    @State var model: EventModel
    var offline = false
    var push: (AppDestination) -> Void = { _ in }
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    var body: some View {
        content
            .navigationTitle(Text("calendar.eventTabLabel"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if model.canEdit, model.shown != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("calendar.editEvent") {
                            push(.calendarEditEvent(id: CalendarLinks.id(eventId: model.eventId, occurrence: model.occurrence)))
                        }
                        .disabled(model.busy)
                        .accessibilityIdentifier("event-edit")
                    }
                }
            }
            .toast($model.toast)
            .task { await model.load() }
            .refreshable { await model.load() }
            .onChange(of: offline) { _, now in model.isOffline = now }
            .onChange(of: model.closed) { _, closed in if closed { dismiss() } }
            .confirmationDialog(
                Text(model.question == .delete ? "calendar.scopeDeleteTitle" : "calendar.scopeRsvpTitle"),
                isPresented: Binding(get: { model.question != nil }, set: { if !$0 { model.question = nil } }),
                titleVisibility: .visible, presenting: model.question
            ) { question in
                switch question {
                case .delete:
                    ForEach(SeriesScope.allCases) { scope in
                        Button(CalendarText.scopeKey(scope), role: .destructive) {
                            Task { await model.delete(scope: scope) }
                        }
                        .accessibilityIdentifier("event-delete-scope-\(scope.rawValue)")
                    }
                case .rsvp(let response):
                    // An answer is for this occurrence or the whole series (Google has no "following").
                    ForEach([SeriesScope.occurrence, .series]) { scope in
                        Button(CalendarText.scopeKey(scope)) {
                            Task { await model.answer(response, scope: scope) }
                        }
                        .accessibilityIdentifier("event-rsvp-scope-\(scope.rawValue)")
                    }
                }
                Button("calendar.cancel", role: .cancel) { model.question = nil }
            }
            .confirmationDialog(
                Text("calendar.deleteConfirmTitle"), isPresented: $model.confirmDelete, titleVisibility: .visible
            ) {
                Button("calendar.deleteEvent", role: .destructive) { Task { await model.delete(scope: nil) } }
                    .accessibilityIdentifier("event-delete-confirm")
                Button("calendar.cancel", role: .cancel) {}
            } message: {
                Text(verbatim: String(format: String(localized: "calendar.deleteConfirmBody"), CalendarText.title(model.shown?.title)))
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("event-screen")
    }

    @ViewBuilder
    private var content: some View {
        if let e = model.shown, !model.gone {
            details(e)
        } else if model.gone {
            EmptyState(title: "calendar.eventNotFound", systemImage: "calendar.badge.exclamationmark", id: "event-gone")
        } else if let failure = model.failure, failure != .offline {
            ErrorState(title: "native.calendar.eventLoadFailed", id: "event-error") { Task { await model.load() } }
        } else if model.failure == .offline {
            EmptyState(title: "native.calendar.eventOffline", systemImage: "icloud.slash", id: "event-offline")
        } else {
            ProgressView().accessibilityIdentifier("event-loading")
        }
    }

    private func details(_ e: CalendarEvent) -> some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: CalendarText.title(e.title))
                        .font(.title2.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                        .layoutProbe("event-title.text")
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("event-title")
                    Text(verbatim: model.whenText(e))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("event-when")
                    if let note = model.zoneNote(e) {
                        Text(verbatim: note)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("event-zone-note")
                    }
                }
                .padding(.vertical, 4)
                if let info = model.calendarInfo {
                    LabeledContent {
                        Text(verbatim: info.name)
                    } label: {
                        Label {
                            Text("calendar.calendarPicker")
                        } icon: {
                            Circle().fill(Color(hex: info.color) ?? LiaisonColor.accent).frame(width: 10, height: 10)
                        }
                    }
                    .accessibilityIdentifier("event-calendar")
                }
                if let repeats = CalendarText.recurrence(e.recurrence) {
                    LabeledContent { Text(verbatim: repeats) } label: { Label("calendar.recurrence", systemImage: "repeat") }
                        .accessibilityIdentifier("event-recurrence")
                }
                if let location = e.location, !location.isEmpty {
                    Label { Text(verbatim: location).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "mappin.and.ellipse") }
                        .accessibilityIdentifier("event-location")
                }
            }
            if let message = e.pushError {
                Section {
                    Label {
                        Text(verbatim: String(format: String(localized: "calendar.pushRejected"), message)).fixedSize(horizontal: false, vertical: true)
                    } icon: { Image(systemName: "exclamationmark.circle") }
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("event-push-error")
                }
            }
            if e.meetLink != nil || e.liaisonCallLink != nil {
                Section {
                    if let link = e.meetLink, let url = URL(string: link), url.scheme == "https" {
                        Button { openURL(url) } label: { Label("calendar.joinMeet", systemImage: "video") }
                            .accessibilityIdentifier("event-join-meet")
                    }
                    if let link = e.liaisonCallLink, let url = URL(string: link), url.scheme == "https" {
                        Button { openURL(url) } label: { Label("native.calendar.joinLiaisonCall", systemImage: "phone") }
                            .accessibilityIdentifier("event-join-call")
                    }
                }
            }
            if e.canRespond {
                Section {
                    RsvpRow(current: e.me?.response, busy: model.busy) { response in Task { await model.answer(response) } }
                } header: {
                    Text("calendar.rsvpQuestion")
                }
            }
            if let description = e.description, !description.isEmpty {
                Section {
                    Text(verbatim: description).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        .accessibilityIdentifier("event-description")
                } header: {
                    Text("calendar.description")
                }
            }
            if !e.attendees.isEmpty {
                Section {
                    ForEach(e.attendees) { a in AttendeeRow(attendee: a) }
                } header: {
                    Text("calendar.attendees")
                }
            }
            if model.canDelete {
                Section {
                    if !e.attendees.isEmpty {
                        Toggle("calendar.notifyCancellation", isOn: $model.notifyGuests)
                            .accessibilityIdentifier("event-notify-cancel")
                    }
                    Button(role: .destructive) { model.askDelete() } label: { Label("calendar.deleteEvent", systemImage: "trash") }
                        .disabled(model.busy)
                        .accessibilityIdentifier("event-delete")
                }
            }
        }
        .listStyle(.insetGrouped)
    }
}

/// Going? Yes / Maybe / No; the current answer is selected.
private struct RsvpRow: View {
    let current: String?
    let busy: Bool
    let answer: (RsvpResponse) -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { buttons }
            VStack(alignment: .leading, spacing: 8) { buttons }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("event-rsvp")
    }

    @ViewBuilder
    private var buttons: some View {
        ForEach(RsvpResponse.allCases.sorted { order($0) < order($1) }, id: \.self) { response in
            let selected = current == response.rawValue
            Button { answer(response) } label: {
                Text(CalendarText.rsvpKey(response))
                    .frame(minWidth: 64, minHeight: 36)
            }
            .buttonStyle(.bordered)
            .tint(selected ? LiaisonColor.accent : .secondary)
            .disabled(busy)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("event-rsvp-\(response.rawValue)")
        }
    }

    private func order(_ r: RsvpResponse) -> Int {
        switch r {
        case .accepted: 0
        case .tentative: 1
        case .declined: 2
        }
    }
}

private struct AttendeeRow: View {
    let attendee: CalendarAttendee

    var body: some View {
        HStack(spacing: 12) {
            Avatar(name: attendee.name ?? attendee.email, seed: attendee.email, baseSize: 32)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: attendee.name ?? attendee.email).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    Text(builtKey: "calendar.attendeeStatus.\(Self.status(attendee.response))")
                    if attendee.organizer { Text(verbatim: "·"); Text("calendar.organizer") }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("event-attendee-\(attendee.email)")
    }

    static func status(_ response: String?) -> String {
        switch response {
        case "accepted", "declined", "tentative": response!
        default: "needsAction"
        }
    }
}

extension CalendarText {
    /// "Weekly", "Every 2 weeks"… from the series' RRULE; nil when it does not repeat.
    static func recurrence(_ lines: [String]) -> String? {
        guard let rule = lines.first(where: { $0.uppercased().hasPrefix("RRULE:") }) else { return nil }
        var parts: [String: String] = [:]
        for part in rule.dropFirst(6).split(separator: ";") {
            let kv = part.split(separator: "=", maxSplits: 1)
            if kv.count == 2 { parts[kv[0].uppercased()] = kv[1].uppercased() }
        }
        let freq = (parts["FREQ"] ?? "").lowercased()
        guard ["daily", "weekly", "monthly", "yearly"].contains(freq) else { return String(localized: "calendar.recurrenceKept") }
        let interval = Int(parts["INTERVAL"] ?? "1") ?? 1
        guard interval > 1 else { return String(localized: String.LocalizationValue(CalendarText.repeatKeyName(freq))) }
        let key = ["daily": "native.calendar.everyDays", "weekly": "native.calendar.everyWeeks",
                   "monthly": "native.calendar.everyMonths", "yearly": "native.calendar.everyYears"][freq]!
        return String.localizedStringWithFormat(NSLocalizedString(key, comment: ""), interval)
    }
}
