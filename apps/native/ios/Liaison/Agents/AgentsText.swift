// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// Catalog copy of the agent screens by key.
typealias AT = SharedText

/// Opens an agent screen on the current session (a calm placeholder before sign-in).
struct AgentsHost<Content: View>: View {
    let app: AppModel
    @ViewBuilder let content: (AgentsSession) -> Content

    var body: some View {
        if let session = app.agents {
            content(session)
        } else {
            ProgressView()
        }
    }
}

func tabLabel(_ t: AgentTab) -> String {
    switch t {
    case .overview: AT.text("kernel.agents.tabOverview")
    case .skills: AT.text("kernel.agents.tabSkills")
    case .routines: AT.text("kernel.agents.tabRoutines")
    case .memory: AT.text("kernel.agentProfileTabMemory")
    case .knowledge: AT.text("kernel.agents.tabKnowledge")
    case .activity: AT.text("kernel.agents.tabActivity")
    case .settings: AT.text("kernel.agents.tabSettings")
    }
}

func kindLabel(_ kind: AgentKind?) -> String? {
    switch kind {
    case .role: AT.text("kernel.agents.kindRole")
    case .personal: AT.text("kernel.agents.kindPersonal")
    case .system: AT.text("kernel.agents.kindSystem")
    case nil: nil
    }
}

/// An agent's name as people read it ("{User}'s agent" in the viewer's language).
func agentName(_ raw: String) -> String { DisplayName.of(raw) }

private func clock(_ hour: Int32, _ minute: Int32) -> String {
    var c = DateComponents()
    c.hour = Int(hour)
    c.minute = Int(minute)
    let date = Calendar.current.date(from: c) ?? Date()
    return date.formatted(date: .omitted, time: .shortened)
}

private func weekday(_ day: Int32) -> String {
    let names = Calendar.current.weekdaySymbols
    return names[Int(day) % names.count]
}

/// A schedule in words (web `describeSchedule`), never a preset's cron.
func scheduleText(_ s: ScheduleText) -> String {
    switch onEnum(of: s) {
    case .none: AT.text("kernel.agentUi.schedule.none")
    case .daily(let d): AT.format("kernel.agentUi.schedule.daily", clock(d.hour, d.minute))
    case .weekdays(let d): AT.format("kernel.agentUi.schedule.weekdays", clock(d.hour, d.minute))
    case .weekly(let w): AT.format("kernel.agentUi.schedule.weekly", weekday(w.dayOfWeek), clock(w.hour, w.minute))
    case .monthly(let m): AT.format("kernel.agentUi.schedule.monthly", clock(m.hour, m.minute))
    case .custom(let c): c.cron
    case .whenEvent(let e): AT.format("kernel.agentUi.schedule.whenEvent", e.label)
    case .whenAnyEvent: AT.text("kernel.agentUi.schedule.whenAnyEvent")
    case .once: AT.text("kernel.agentUi.schedule.once")
    case .onceAt(let o): AT.format("kernel.agentUi.schedule.onceAt", dateTime(o.epochMs))
    }
}

func dateTime(_ ms: Int64) -> String {
    Date(timeIntervalSince1970: Double(ms) / 1000).formatted(date: .abbreviated, time: .shortened)
}

/// "in 3 hours", "2 days ago": the platform's relative time.
func relative(_ ms: Int64, now: Int64) -> String {
    let f = RelativeDateTimeFormatter()
    f.unitsStyle = .full
    return f.localizedString(for: Date(timeIntervalSince1970: Double(ms) / 1000), relativeTo: Date(timeIntervalSince1970: Double(now) / 1000))
}

func relativeIso(_ iso: String?, now: Int64) -> String? {
    guard let ms = RoutineSchedule.shared.parseInstant(iso: iso) else { return nil }
    return relative(ms.int64Value, now: now)
}

/// An agent's capability category (an app, or the wildcard) as people name it, never its id (web `categoryChip`).
func capabilityText(_ category: String) -> String {
    AppNames.shared.capability(category: category, text: { SearchLabels.localized($0) })
}

/// A routine's lifecycle status in the web's words (an unknown one with its underscores opened).
func routineStatusText(_ status: String) -> String {
    if let key = SwiftAgents.shared.routineStatusKey(status: status) { return AT.text(key) }
    return RoutineStatus.shared.humanize(status: status)
}

/// A run's outcome in the web's words. A no-credits status carries no top-up link anywhere (S14).
func runStatusText(_ status: String) -> String {
    if let key = SwiftAgents.shared.runStatusKey(status: status) { return AT.text(key) }
    return RoutineStatus.shared.humanize(status: status)
}

func groupLabel(_ g: RoutineGroup) -> String {
    switch g {
    case .running: AT.text("kernel.agents.groupRoutinesOn")
    case .switchedOff: AT.text("kernel.agents.groupRoutinesOff")
    }
}

func memoryGroupLabel(_ g: MemoryGroup) -> String {
    switch g {
    case .index: AT.text("kernel.agentMemoryGroupIndex")
    case .topics: AT.text("kernel.agentMemoryGroupTopics")
    case .episodes: AT.text("kernel.agentMemoryGroupEpisodes")
    case .checkpoints: AT.text("kernel.agentMemoryGroupCheckpoints")
    }
}

extension AgentColor {
    var label: String { AT.text(key) }
    var color: Color {
        Color(red: Double((rgb >> 16) & 0xFF) / 255, green: Double((rgb >> 8) & 0xFF) / 255, blue: Double(rgb & 0xFF) / 255)
    }
}

/// The activity row's words: the catalog's when it names the event, else the server's summary.
func activityText(_ row: ActivityRow) -> String {
    if let key = row.labelKey { return AT.text(key) }
    return row.item.summary
}

func noticeText(_ n: AgentNotice) -> String {
    switch n {
    case .offline: AT.text("native.agents.offlineWrite")
    case .saveFailed, .toggleFailed: AT.text("kernel.agents.saveFailed")
    case .saved, .templateOn: AT.text("kernel.agentUi.saved")
    case .deleteFailed: AT.text("native.agents.deleteFailed")
    case .runQueued: AT.text("native.agents.runQueued")
    case .runFailed: AT.text("kernel.agentForms.runFailed")
    case .addedToChannel(let name): AT.format("native.agents.addedToChannel", name)
    case .addFailed: AT.text("kernel.agents.addToChannelFailed")
    case .forgotten: AT.text("native.agents.forgotten")
    case .forgetFailed: AT.text("kernel.agentMemoryForgetFailed")
    case .archiveBlocked: AT.text("kernel.agentArchiveBlocked")
    case .archived: AT.text("kernel.agentUi.archived")
    case .archiveFailed, .messageFailed: AT.text("kernel.somethingWentWrong")
    case .picture(let r):
        switch r {
        case .tooLarge: AT.text("kernel.agents.pictureTooLarge")
        case .unsupported: AT.text("kernel.agents.pictureUnsupported")
        default: AT.text("kernel.agents.pictureFailed")
        }
    case .colorFailed: AT.text("kernel.agents.colorFailed")
    case .templateFailed: AT.text("native.agents.templateFailed")
    }
}

func modelLabel(_ choice: ModelChoice) -> String {
    switch onEnum(of: choice) {
    case .auto: AT.text("kernel.agents.modelAuto")
    case .listed(let l): l.option.name
    case .unavailable(let u): AT.format("kernel.agents.modelUnavailable", u.id)
    }
}

// ---- chrome ----------------------------------------------------------------------------------

struct AgentNoticeOverlay: ViewModifier {
    let session: AgentsSession

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let notice = session.notice {
                HStack(spacing: 10) {
                    Text(verbatim: noticeText(notice.value))
                        .font(.subheadline.weight(.medium))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("agents.notice.text")
                    Button {
                        if session.notice?.id == notice.id { session.notice = nil }
                    } label: {
                        Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(.secondary).frame(minWidth: 28, minHeight: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("native.kit.dismiss"))
                }
                .padding(.leading, 16)
                .padding(.trailing, 8)
                .padding(.vertical, 8)
                .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("agents.notice")
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: notice.id) {
                    AccessibilityNotification.Announcement(noticeText(notice.value)).post()
                    do { try await Task.sleep(for: .seconds(4)) } catch { return }
                    if session.notice?.id == notice.id { withAnimation(.snappy) { session.notice = nil } }
                }
            }
        }
        .animation(.snappy, value: session.notice?.id)
    }
}

extension View {
    /// The agents chrome: notices at the bottom, the offline note on a stale copy or offline.
    func agentsChrome(_ session: AgentsSession, stale: Bool = false) -> some View {
        modifier(AgentNoticeOverlay(session: session))
            .safeAreaInset(edge: .top, spacing: 0) {
                if stale || session.isOffline {
                    OfflineBanner(id: "agents.offline").padding(.horizontal, 16).padding(.vertical, 6)
                }
            }
    }

    /// An agent screen's test id on a container, so the ids of what it shows stay their own.
    func agentsScreen(_ id: String) -> some View {
        accessibilityElement(children: .contain).accessibilityIdentifier(id)
    }
}

/// A read that failed or was refused: never an empty state.
struct AgentProblemView: View {
    let problem: AgentProblem
    var id = "agents.tab.failed"
    var failed: LocalizedStringKey = "native.agents.tabFailed"
    let retry: () -> Void

    var body: some View {
        switch problem {
        case .noAccess:
            Text("kernel.agents.noAccess").foregroundStyle(.secondary).padding(16).accessibilityIdentifier("agents.tab.noAccess")
        case .rateLimited: ErrorState(title: "kernel.agentProfileRateLimited", id: id, retry: retry)
        case .gone:
            EmptyState(title: "kernel.agentProfileNotFound", systemImage: "questionmark.circle", id: id)
        case .failed: ErrorState(title: failed, id: id, retry: retry)
        }
    }
}

/// An agent's disc: its initials on its colour.
struct AgentDisc: View {
    let name: String
    let agentId: String
    let color: Int64?
    var size: CGFloat = 40

    var body: some View {
        // The web's agent gradient for the slot (its stop colours from the shared core).
        let c = LiaisonColor.agent(agentId, stored: color)
        Text(verbatim: initials)
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Circle().fill(LinearGradient(colors: [c.from, c.to], startPoint: .topLeading, endPoint: .bottomTrailing)))
            .accessibilityHidden(true)
    }

    private var initials: String {
        let words = agentName(name).split(separator: " ").prefix(2)
        return words.compactMap { $0.first.map(String.init) }.joined().uppercased()
    }
}
