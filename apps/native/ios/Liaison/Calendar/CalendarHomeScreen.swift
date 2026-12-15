// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// The calendar (`/calendar`): on a phone the agenda (the web's phone tier: a day strip, then
/// one header per day that holds something); on iPad the month grid and the week / day time
/// grid with the Month / Week / Day switcher. Events open as pushed screens.
struct CalendarScreen: View {
    let app: AppModel
    var mode: CalendarMode?
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let client = app.client?.calendar {
            CalendarHomeScreen(client: client, offline: app.isOffline, startMode: mode) { destination in
                app.setPath(app.path(for: app.selectedTab) + [destination], for: app.selectedTab)
            } openSettingsInBrowser: { url in
                // Connect and reconnect run in the system browser (D15), never an embedded web view.
                openURL(url)
            }
        } else {
            EmptyState(title: "kernel.nav.calendar", systemImage: "calendar", id: "calendar-unavailable")
        }
    }
}

struct CalendarHomeScreen: View {
    @State private var model: CalendarModel
    let offline: Bool
    let push: (AppDestination) -> Void
    let openSettingsInBrowser: (URL) -> Void
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.scenePhase) private var scenePhase

    init(
        client: CalendarClient, offline: Bool, startMode: CalendarMode?, calendar: Calendar = .autoupdatingCurrent,
        now: @escaping () -> Date = Date.init, push: @escaping (AppDestination) -> Void,
        openSettingsInBrowser: @escaping (URL) -> Void
    ) {
        _model = State(initialValue: CalendarModel(client: client, mode: startMode ?? .agenda, isOffline: offline, calendar: calendar, now: now))
        self.offline = offline
        self.push = push
        self.openSettingsInBrowser = openSettingsInBrowser
    }

    /// For snapshots and tests: a model already built.
    init(model: CalendarModel, push: @escaping (AppDestination) -> Void = { _ in }) {
        _model = State(initialValue: model)
        offline = model.isOffline
        self.push = push
        openSettingsInBrowser = { _ in }
    }

    private var isPad: Bool { sizeClass == .regular }
    @State private var notices = CalendarNotices.shared

    /// "Event deleted" with Undo for 8 s, after the event screen closed on a delete.
    @ViewBuilder
    private var undoBar: some View {
        if let offer = notices.undo(for: model.client.sessionKey, now: Date()) {
            HStack(spacing: 12) {
                Text(verbatim: offer.text).font(.subheadline.weight(.medium))
                Spacer(minLength: 0)
                Button("calendar.undo") {
                    notices.clear(offer.id)
                    Task { await model.undo(offer) }
                }
                .font(.subheadline.weight(.semibold))
                .accessibilityIdentifier("calendar-undo")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .glassEffect(.regular, in: Capsule())
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("calendar-undo-bar")
            .task(id: offer.id) {
                // What is left of its 8 s (counted from the delete, not from this bar appearing).
                let left = max(0, UndoOffer.lifetime - Date().timeIntervalSince(offer.createdAt))
                // Only a sleep that ran out clears it: a bar that goes (the screen redrawn,
                // covered or left) cancels its task, and the offer stays for the bar that shows.
                guard (try? await Task.sleep(for: .seconds(left))) != nil else { return }
                notices.clear(offer.id)
            }
        }
    }

    var body: some View {
        content
            .navigationTitle(Text(verbatim: monthTitle))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .bottomBarActionsClearTheTabBar()
            .toast($model.toast)
            .safeAreaInset(edge: .bottom, spacing: 0) { undoBar }
            .onChange(of: notices.saved, initial: true) { _, saved in
                if let saved {
                    model.toast = ToastMessage(text: saved)
                    notices.saved = nil
                }
            }
            .task {
                // A phone draws the agenda; iPad the grids (a mode a phone cannot draw falls back).
                if isPad, model.mode == .agenda { model.mode = .month }
                if !isPad, model.mode != .agenda { model.mode = .agenda }
                model.startChanges()
                await model.load()
            }
            .onDisappear { model.stopChanges() }
            .onChange(of: offline) { _, now in
                model.isOffline = now
                if !now { Task { await model.refresh(lists: true) } }
            }
            .refreshable { await model.refresh(lists: true) }
            .confirmationDialog(
                Text("calendar.scopeMoveTitle"), isPresented: Binding(get: { model.pendingMove != nil }, set: { if !$0 { model.pendingMove = nil } }),
                titleVisibility: .visible, presenting: model.pendingMove
            ) { move in
                ForEach(move.scopes) { scope in
                    Button(CalendarText.scopeKey(scope)) {
                        Task { await model.commitMove(move.occurrence, start: move.start, end: move.end, scope: scope) }
                    }
                    .accessibilityIdentifier("calendar-move-scope-\(scope.rawValue)")
                }
                Button("calendar.cancel", role: .cancel) { model.pendingMove = nil }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("calendar-home")
    }

    private var monthTitle: String {
        Self.monthTitle(model.focus.start(in: model.calendar), calendar: model.calendar, compact: !isPad, now: Date())
    }

    /// The bar's title. A phone's bar also holds back, Today, + and the menu, so it says only
    /// the month in the current year ("décembre") and a short month with the year otherwise
    /// ("sept. 2027"), as Apple Calendar does: a long month and year ("décembre 2026") was cut.
    static func monthTitle(_ date: Date, calendar: Calendar, compact: Bool, now: Date, locale: Locale = .autoupdatingCurrent) -> String {
        var style = Date.FormatStyle(timeZone: calendar.timeZone)
        style.calendar = calendar
        style.locale = locale
        guard compact else { return date.formatted(style.month(.wide).year()) }
        if calendar.component(.year, from: date) == calendar.component(.year, from: now) {
            return date.formatted(style.month(.wide))
        }
        return date.formatted(style.month(.abbreviated).year())
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { model.goToday() } label: { Text("calendar.today") }
                .accessibilityIdentifier("calendar-today")
            Button {
                push(.calendarNewEvent(start: nil, allDay: false))
            } label: {
                Label("calendar.newEvent", systemImage: "plus")
            }
            .disabled(!model.abilities.write)
            .accessibilityIdentifier("calendar-new")
        }
        if isPad {
            // iPad has no week strip to swipe: previous and next stay one tap away up top.
            ToolbarItemGroup(placement: .topBarLeading) {
                previousButton
                nextButton
            }
            ToolbarItem(placement: .bottomBar) {
                Picker(selection: Binding(get: { model.mode }, set: { model.setMode($0) })) {
                    Text("native.calendar.viewMonth").tag(CalendarMode.month)
                    Text("native.calendar.viewWeek").tag(CalendarMode.week)
                    Text("native.calendar.viewDay").tag(CalendarMode.day)
                } label: {
                    Text("native.calendar.viewPicker")
                }
                .pickerStyle(.segmented)
                .fixedSize()
                .accessibilityIdentifier("calendar-mode")
            }
        }
        // Settings (and on a phone previous / next month, the strip swipes by week) live in
        // the bar's menu, as Apple Calendar keeps them: no floating "< ⚙ >" over the list.
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                if !isPad {
                    Section {
                        previousButton
                        nextButton
                    }
                }
                Button { push(.calendarSettings) } label: { Label("calendar.connectionsSettingsLabel", systemImage: "gearshape") }
                    .accessibilityIdentifier("calendar-settings")
            } label: {
                Label("native.calendar.actions", systemImage: "ellipsis")
            }
            .accessibilityIdentifier("calendar-actions")
        }
    }

    private var previousButton: some View {
        Button { model.go(-1) } label: { Label(previousLabel, systemImage: "chevron.backward") }
            .accessibilityIdentifier("calendar-previous")
    }

    private var nextButton: some View {
        Button { model.go(1) } label: { Label(nextLabel, systemImage: "chevron.forward") }
            .accessibilityIdentifier("calendar-next")
    }

    private var previousLabel: LocalizedStringKey { model.mode == .agenda || model.mode == .month ? "calendar.prevMonth" : "calendar.previous" }
    private var nextLabel: LocalizedStringKey { model.mode == .agenda || model.mode == .month ? "calendar.nextMonth" : "calendar.next" }

    @ViewBuilder
    private var content: some View {
        switch model.homeState {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityIdentifier("calendar-loading")
        case .ready:
            VStack(spacing: 0) {
                if model.showsLoadFailure { loadFailureBar }
                if model.mode == .agenda {
                    AgendaView(model: model, open: open)
                } else if model.mode == .month {
                    MonthGridView(model: model, open: open, openDay: { day in
                        model.mode = .day
                        model.setFocus(day)
                        Task { await model.load() }
                    })
                } else {
                    TimeGridView(model: model, open: open) { start in
                        push(.calendarNewEvent(start: start.timeIntervalSince1970, allDay: false))
                    }
                }
            }
        case .connect:
            EmptyState(
                title: "calendar.noCalendarsYet", systemImage: "calendar.badge.plus",
                actionTitle: "calendar.connectCta", action: { openWeb("/settings/apps/calendar") }, id: "calendar-connect")
        case .accountsFailed(let message):
            ErrorState(title: "native.calendar.accountsFailedTitle", id: "calendar-accounts-failed") { Task { await model.load() } }
                .overlay(alignment: .bottom) {
                    Text(verbatim: String(format: String(localized: "calendar.accountsLoadFailed"), message))
                        .font(.footnote).foregroundStyle(.secondary).padding()
                }
        case .accountFailed(let account):
            AccountFailedView(model: model, account: account) { openWeb("/settings/apps/calendar") }
        case .importing:
            VStack(spacing: 12) {
                ProgressView()
                Text("calendar.importInProgress").multilineTextAlignment(.center).foregroundStyle(.secondary)
            }
            .padding()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("calendar-importing")
        case .noneSelected:
            EmptyState(
                title: "calendar.noCalendarSelected", systemImage: "calendar",
                actionTitle: "calendar.openSettings", action: { push(.calendarSettings) }, id: "calendar-none-selected")
        }
    }

    private var loadFailureBar: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("calendar.eventsLoadFailed")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .layoutProbe("calendar-load-failed.text")
            Spacer(minLength: 0)
            Button("calendar.retry") { Task { await model.refresh(lists: true) } }
                .font(.footnote.weight(.semibold))
                .accessibilityIdentifier("calendar-load-failed.retry")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-load-failed")
    }

    private func open(_ occurrence: CalendarOccurrence) {
        push(.calendarEvent(id: CalendarLinks.id(eventId: occurrence.eventId, occurrence: occurrence.recurring ? occurrence.occurrenceStart : nil)))
    }

    private func openWeb(_ path: String) {
        guard let origin = model.client.serverOrigin, let url = URL(string: origin + path) else { return }
        openSettingsInBrowser(url)
    }
}

/// An account whose import failed or whose access was revoked: Retry or reconnect.
private struct AccountFailedView: View {
    let model: CalendarModel
    let account: CalendarAccount
    let reconnect: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label {
                Text(verbatim: account.needsReconnect
                     ? String(localized: "calendar.reauthRequired")
                     : String(format: String(localized: "calendar.importFailed"), account.identifier))
            } icon: { Image(systemName: "exclamationmark.icloud") }
        } description: {
            if account.failed {
                Text(verbatim: account.lastSyncError ?? String(localized: "calendar.importFailedNoDetail"))
            }
        } actions: {
            if account.failed && (!account.isOrg || model.abilities.manageOrg) {
                SecondaryButton(title: "calendar.retryImport", systemImage: "arrow.clockwise", id: "calendar-account-retry") {
                    Task { await model.retryImport(account) }
                }
            }
            SecondaryButton(title: "kernel.settingsPage.reconnect", id: "calendar-account-reconnect", action: reconnect)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-account-failed")
    }
}

// ---- agenda (phone) --------------------------------------------------------------

/// The phone agenda: the week strip (tap a day to jump to it), then the month's days that hold
/// something, each occurrence with its calendar's colour bar, its time ("All day") and title.
struct AgendaView: View {
    let model: CalendarModel
    let open: (CalendarOccurrence) -> Void

    var body: some View {
        let days = model.agendaDays
        VStack(spacing: 0) {
            DayStrip(model: model)
            ScrollViewReader { proxy in
                List {
                    ForEach(days) { day in
                        Section {
                            ForEach(day.occurrences) { o in
                                Button { open(o) } label: { AgendaRow(model: model, occurrence: o) }
                                    .buttonStyle(.plain)
                                    .accessibilityIdentifier("calendar-occurrence-\(o.eventId)-\(day.day.key)")
                            }
                        } header: {
                            AgendaDayHeader(model: model, day: day.day)
                        }
                        .id(day.day)
                    }
                }
                .listStyle(.insetGrouped)
                .overlay {
                    if days.isEmpty && model.loaded && !model.showsLoadFailure {
                        EmptyState(title: "kernel.calendarAgendaEmpty", systemImage: "calendar", id: "calendar-agenda-empty")
                    } else if days.isEmpty && !model.loaded {
                        ProgressView()
                    }
                }
                .onChange(of: model.focus, initial: true) { _, focus in scroll(proxy, to: focus, in: days) }
                .onChange(of: days.map(\.day)) { _, _ in scroll(proxy, to: model.focus, in: days) }
            }
        }
        .accessibilityElement(children: .contain)
            .accessibilityIdentifier("calendar-agenda")
    }

    private func scroll(_ proxy: ScrollViewProxy, to focus: CalendarDay, in days: [AgendaDay]) {
        guard let target = days.first(where: { $0.day >= focus }) ?? days.last else { return }
        // The day's header at the top edge, right under the strip: never the cut-off tail of
        // the day before (Apple Calendar's list lands on the day the same way).
        proxy.scrollTo(target.day, anchor: .top)
    }
}

/// The seven days of the focused week on the bar's material (Apple Calendar's strip): today
/// an accent-filled circle, the selected day outlined in the accent; a tap jumps the agenda to
/// that day, a horizontal swipe moves a week (VoiceOver: swipe up / down on the strip).
private struct DayStrip: View {
    let model: CalendarModel
    @ScaledMetric(relativeTo: .callout) private var disc: CGFloat = 34

    var body: some View {
        HStack(spacing: 4) {
            ForEach(model.stripDays, id: \.self) { day in
                let date = day.start(in: model.calendar)
                let selected = day == model.focus
                let isToday = day == model.today
                Button { model.setFocus(day) } label: {
                    VStack(spacing: 4) {
                        Text(date, format: Date.FormatStyle(timeZone: model.calendar.timeZone).weekday(.narrow))
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text(day.day, format: .number.grouping(.never))
                            .font(.callout.weight(isToday || selected ? .semibold : .regular).monospacedDigit())
                            .foregroundStyle(isToday ? LiaisonColor.onAccent : (selected ? LiaisonColor.accent : .primary))
                            .frame(minWidth: disc, minHeight: disc)
                            .background {
                                if isToday {
                                    Circle().fill(LiaisonColor.accent)
                                } else if selected {
                                    Circle().strokeBorder(LiaisonColor.accent, lineWidth: 1.5)
                                }
                            }
                            .overlay {
                                // Today and selected at once: a ring outside the filled disc.
                                if isToday && selected {
                                    Circle().strokeBorder(LiaisonColor.accent, lineWidth: 1.5).padding(-4)
                                }
                            }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(date, format: .dateTime.weekday(.wide).day().month(.wide)))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("calendar-strip-\(day.key)")
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
        .padding(.bottom, 8)
        .contentShape(Rectangle())
        .simultaneousGesture(
            DragGesture(minimumDistance: 24).onEnded { drag in
                let dx = drag.translation.width
                guard abs(dx) > abs(drag.translation.height), abs(dx) > 44 else { return }
                shiftWeek(dx < 0 ? 1 : -1)
            }
        )
        // A bar over the list, with its hairline, so the list scrolls under an edge.
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-strip")
    }

    private func shiftWeek(_ step: Int) {
        withAnimation(.snappy) { model.setFocus(model.focus.adding(days: 7 * step, in: model.calendar)) }
    }
}

private struct AgendaDayHeader: View {
    let model: CalendarModel
    let day: CalendarDay

    var body: some View {
        let date = day.start(in: model.calendar)
        HStack(spacing: 8) {
            Text(date, format: Date.FormatStyle(timeZone: model.calendar.timeZone).weekday(.wide).day().month(.wide))
                .foregroundStyle(day == model.today ? LiaisonColor.accent : .primary)
            if day == model.today {
                Text("calendar.today")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(LiaisonColor.accent)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(LiaisonColor.accent.opacity(0.14), in: Capsule())
            }
        }
        .accessibilityIdentifier("calendar-agenda-day-\(day.key)")
    }
}

/// One occurrence (Apple Calendar's list row): a 4 pt bar in its calendar's colour, the time
/// column (start over end, monospaced digits) and the title. At accessibility sizes the time
/// goes over the title so neither is squeezed.
struct AgendaRow: View {
    let model: CalendarModel
    let occurrence: CalendarOccurrence
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The widest time's width in this locale and text size (`CalendarText.widestTime`).
    @State private var timeColumn: CGFloat = 0

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            RoundedRectangle(cornerRadius: 2, style: .continuous)
                .fill(Color(hex: model.colorHex(occurrence)) ?? LiaisonColor.accent)
                .frame(width: 4)
                .frame(maxHeight: .infinity)
                .accessibilityHidden(true)
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 2) {
                    times
                    title
                }
            } else {
                // The column is as wide as the widest time in this locale and text size
                // ("10:58 PM", "22:58"), so a 12-hour time never wraps and the titles line up.
                times
                    .frame(width: timeColumn > 0 ? timeColumn : nil, alignment: .leading)
                    .background(alignment: .topLeading) {
                        Text(verbatim: CalendarText.widestTime(calendar: model.calendar))
                            .font(.subheadline.monospacedDigit())
                            .lineLimit(1)
                            .fixedSize()
                            .hidden()
                            .accessibilityHidden(true)
                            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { timeColumn = ceil($0) }
                    }
                title
            }
            Spacer(minLength: 0)
            if occurrence.recurring {
                Image(systemName: "repeat").font(.caption).foregroundStyle(.tertiary).accessibilityHidden(true)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 4)
        .opacity(occurrence.declined ? 0.6 : 1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var title: some View {
        Text(verbatim: CalendarText.title(occurrence.title))
            .font(.body)
            .strikethrough(occurrence.declined)
            .foregroundStyle(occurrence.declined ? .secondary : .primary)
            .fixedSize(horizontal: false, vertical: true)
            .layoutProbe("calendar-row-\(occurrence.eventId).title")
    }

    private var times: some View {
        let parts = CalendarText.timeParts(occurrence, calendar: model.calendar)
        return VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: parts.start)
                .foregroundStyle(.primary)
            if let end = parts.end {
                Text(verbatim: end).foregroundStyle(.secondary)
            }
        }
        // A time stays on one line; "All day" may wrap inside the column.
        .lineLimit(occurrence.allDay ? nil : 1)
        .font(.subheadline.monospacedDigit())
        .fixedSize(horizontal: false, vertical: true)
        // VoiceOver reads the range as one ("14:00 – 15:00"), not two numbers.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: CalendarText.timeRange(occurrence, calendar: model.calendar)))
    }
}

// ---- month grid (iPad) -------------------------------------------------------------

/// The month grid: each day with up to three titles and "+{count} more" (iPad only: a phone
/// never squeezes seven columns).
struct MonthGridView: View {
    let model: CalendarModel
    let open: (CalendarOccurrence) -> Void
    let openDay: (CalendarDay) -> Void
    private let shown = 3

    var body: some View {
        let weeks = model.monthWeeks
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                ForEach(weeks.first ?? [], id: \.self) { day in
                    Text(day.start(in: model.calendar), format: Date.FormatStyle(timeZone: model.calendar.timeZone).weekday(.abbreviated))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.vertical, 6)
            Divider()
            ForEach(weeks, id: \.self) { week in
                HStack(spacing: 0) {
                    ForEach(week, id: \.self) { day in cell(day) }
                }
                .frame(maxHeight: .infinity)
                Divider()
            }
        }
        .accessibilityElement(children: .contain)
            .accessibilityIdentifier("calendar-month")
    }

    private func cell(_ day: CalendarDay) -> some View {
        let items = model.occurrences(on: day)
        let inMonth = day.month == model.focus.month
        return VStack(alignment: .leading, spacing: 2) {
            Button { openDay(day) } label: {
                Text(day.day, format: .number.grouping(.never))
                    .font(.callout.weight(day == model.today ? .bold : .regular))
                    .foregroundStyle(day == model.today ? LiaisonColor.accent : (inMonth ? .primary : .secondary))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(day.start(in: model.calendar), format: .dateTime.weekday(.wide).day().month(.wide)))
            ForEach(items.prefix(shown)) { o in
                Button { open(o) } label: {
                    HStack(spacing: 4) {
                        RoundedRectangle(cornerRadius: 2).fill(Color(hex: model.colorHex(o)) ?? LiaisonColor.accent).frame(width: 3)
                        Text(verbatim: CalendarText.title(o.title))
                            .font(.caption)
                            .strikethrough(o.declined)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("calendar-month-occurrence-\(o.eventId)-\(day.key)")
            }
            if items.count > shown {
                Button { openDay(day) } label: {
                    Text(verbatim: String(format: String(localized: "calendar.moreEvents"), String(items.count - shown)))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("calendar-month-more-\(day.key)")
            }
            Spacer(minLength: 0)
        }
        .padding(4)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(inMonth ? Color.clear : Color.secondary.opacity(0.06))
        .overlay(alignment: .trailing) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar-month-day-\(day.key)")
    }
}

// ---- shared bits ---------------------------------------------------------------------

extension Color {
    /// `#rrggbb`, nil for anything else.
    init?(hex: String?) {
        guard let hex, hex.hasPrefix("#"), hex.count == 7, let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(
            red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
    }
}

extension CalendarText {
    /// "Untitled event" for an empty title.
    static func title(_ title: String?) -> String {
        let t = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return t.isEmpty ? String(localized: "calendar.untitledEvent") : t
    }

    /// The agenda's time column: "All day" alone, or the start and the end in the device's zone.
    static func timeParts(_ o: CalendarOccurrence, calendar: Calendar) -> (start: String, end: String?) {
        if o.allDay { return (String(localized: "calendar.allDay"), nil) }
        var style = Date.FormatStyle(timeZone: calendar.timeZone).hour().minute()
        style.calendar = calendar
        return (o.start.formatted(style), o.end.formatted(style))
    }

    /// The widest time the agenda shows in this locale ("10:58 PM", "22:58"): its column's width.
    static func widestTime(calendar: Calendar) -> String {
        var style = Date.FormatStyle(timeZone: calendar.timeZone).hour().minute()
        style.calendar = calendar
        let late = calendar.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: 22, minute: 58)) ?? Date()
        return late.formatted(style)
    }

    /// "All day", or "14:00 – 15:00" in the device's zone.
    static func timeRange(_ o: CalendarOccurrence, calendar: Calendar) -> String {
        if o.allDay { return String(localized: "calendar.allDay") }
        var style = Date.FormatStyle(timeZone: calendar.timeZone).hour().minute()
        style.calendar = calendar
        return "\(o.start.formatted(style)) – \(o.end.formatted(style))"
    }
}

/// The event link's id: `<event id>` or `<series id>~<occurrence key>` (the core's EventLink,
/// the web's event tabs).
enum CalendarLinks {
    static func id(eventId: String, occurrence: CalendarPoint?) -> String {
        EventLink.shared.idOf(
            eventId: eventId,
            occurrence: occurrence.map { LiaisonCore.CalendarPoint(date: $0.date, dateTime: $0.dateTime, timeZone: $0.timeZone) })
    }

    static func parse(_ id: String) -> (eventId: String, occurrence: CalendarPoint?) {
        let pair = EventLink.shared.parse(id: id)
        let eventId = (pair.first as? String) ?? id
        let point = (pair.second as? LiaisonCore.CalendarPoint).map { CalendarPoint(date: $0.date, dateTime: $0.dateTime, timeZone: $0.timeZone) }
        return (eventId, point)
    }
}
