// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P5 T5.5 Agents on iOS: the page models over the core (access and tabs, keyed creates and
/// Run now, set-style On / Off, realtime rows patched in place, no-credits statuses) on the
/// stand-in server, and the core's agent links as app destinations.
@MainActor
final class AgentsTests: XCTestCase {
    private var offline = false

    private func session(_ configure: (StubAgentsService) -> Void = { _ in }) -> (AgentsSession, StubAgentsService) {
        let service = StubAgentsService()
        service.member = false
        service.fails = false
        configure(service)
        return (AgentsSession(service: service) { [unowned self] in self.offline }, service)
    }

    private func until(_ timeout: TimeInterval = 10, _ condition: () -> Bool) async -> Bool {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return condition()
    }

    // ---- page and access -----------------------------------------------------------------

    func testOwnerSeesEveryTabAMemberOnlyFiveAndNoneDisabled() async {
        let (s, _) = session()
        let owner = AgentPageModel(session: s, handle: "self")
        await owner.start(asked: nil)
        XCTAssertEqual(owner.access?.visibleTabs, [.overview, .skills, .routines, .memory, .knowledge, .activity, .settings])

        let (m, _) = session { $0.member = true }
        let member = AgentPageModel(session: m, handle: "support")
        await member.start(asked: .settings)
        XCTAssertEqual(member.access?.visibleTabs, [.overview, .skills, .routines, .memory, .knowledge])
        XCTAssertEqual(member.tab, .overview, "an unpermitted tab in a link opens Overview")
    }

    func testPersonalAgentReadsAsItsOwnersAgentAndAFailedPageIsNotEmpty() async {
        XCTAssertEqual(agentName("Ada's agent"), String(format: String(localized: "kernel.agents.ownersAgent"), "Ada"))
        let (s, _) = session { $0.fails = true }
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: nil)
        XCTAssertNil(page.page.value)
        XCTAssertEqual(page.page.problem, .failed)
    }

    func testRoutinesGroupAndNoCreditsShowsTheStatusOnly() async {
        let (s, _) = session()
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: .routines)
        let loaded = await until { page.routines.value != nil }
        XCTAssertTrue(loaded)
        let sections = SwiftAgents.shared.sections(routines: page.routines.value!, nowMs: agentsNowMs())
        XCTAssertEqual(sections.map(\.group), [.running, .switchedOff])
        let paused = page.routines.value!.first { $0.id == AgentFixtures.paused }!
        XCTAssertTrue(RoutineStatus.shared.isNoCredits(status: paused.status))
        XCTAssertEqual(routineStatusText(paused.status), String(localized: "kernel.agents.status.pausedNoCredits"))
    }

    func testRealtimeStatusPatchesTheOneRowInPlace() async {
        let (s, service) = session()
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: .routines)
        _ = await until { page.routines.value != nil }
        service.send(AgentChangeRoutineStatus(routineId: AgentFixtures.daily, status: "paused_user", ranAt: nil, lastRunError: nil, hasLastRunError: false))
        let patched = await until { page.routines.value?.first { $0.id == AgentFixtures.daily }?.status == "paused_user" }
        XCTAssertTrue(patched)
        XCTAssertEqual(page.routines.value?.map(\.id), [AgentFixtures.daily, AgentFixtures.paused, AgentFixtures.off], "same rows, same order")
    }

    func testOnOffIsSetStyleAndRefusedOffline() async {
        let (s, service) = session()
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: .routines)
        _ = await until { page.routines.value != nil }
        page.setRoutineEnabled(AgentFixtures.off, true)
        XCTAssertEqual(page.routines.value?.first { $0.id == AgentFixtures.off }?.enabled, true, "shown at once")
        _ = await until { page.busy.isEmpty }
        let row = try? await service.routine(agentId: nil, id: AgentFixtures.off)
        XCTAssertEqual(row?.enabled, true)

        offline = true
        page.setRoutineEnabled(AgentFixtures.off, false)
        XCTAssertEqual(s.notice?.value, .offline)
        XCTAssertEqual(page.routines.value?.first { $0.id == AgentFixtures.off }?.enabled, true)
        offline = false
    }

    // ---- keyed writes --------------------------------------------------------------------

    func testARoutineCreatedTwiceByALostAnswerExistsOnce() async {
        let (s, service) = session { $0.loseNextAnswer = true }
        let form = RoutineFormModel(session: s, agentId: AgentFixtures.mine, routineId: nil)
        var d = form.draft
        d.name = "weekly-report"
        d.description = "Every Monday"
        d.prompt = "Write the weekly report."
        form.edit(d)
        var done: [String] = []
        form.save { done.append($0) }
        _ = await until { !form.saving }
        XCTAssertTrue(done.isEmpty, "the answer was lost")
        form.save { done.append($0) }
        _ = await until { !form.saving && !done.isEmpty }
        XCTAssertEqual(done.count, 1)
        XCTAssertEqual(service.createKeys.count, 2)
        XCTAssertEqual(Set(service.createKeys).count, 1, "the resend carries the same key")
        XCTAssertEqual(service.routineCount, 4, "one routine created")
    }

    func testAnIncompleteRoutineIsNotSent() async {
        let (s, service) = session()
        let form = RoutineFormModel(session: s, agentId: AgentFixtures.mine, routineId: nil)
        form.save { _ in }
        XCTAssertEqual(form.shown.count, 3)
        XCTAssertEqual(form.shown.first, .name)
        XCTAssertEqual(form.shown.last, .prompt)
        XCTAssertTrue(service.createKeys.isEmpty)
    }

    func testRunNowRunsOncePerPressAndAResendKeepsTheKey() async {
        let (s, service) = session { $0.loseNextAnswer = true }
        let routine = RoutineModel(session: s, agentId: AgentFixtures.mine, routineId: AgentFixtures.daily)
        await routine.start()
        routine.runNow()
        routine.runNow()
        _ = await until { !routine.running }
        XCTAssertEqual(service.runKeys.count, 1, "a second press while running sends nothing")
        XCTAssertEqual(s.notice?.value, .runFailed)
        routine.runNow()
        _ = await until { !routine.running }
        XCTAssertEqual(service.runKeys.count, 2)
        XCTAssertEqual(service.runKeys[0], service.runKeys[1], "the lost answer's key is sent again")
        XCTAssertEqual(s.notice?.value, .runQueued)
        routine.runNow()
        _ = await until { !routine.running }
        XCTAssertNotEqual(service.runKeys[2], service.runKeys[1], "a new press after an answer is a new run")
    }

    func testRunsAndTranscriptLoad() async {
        let (s, _) = session()
        let routine = RoutineModel(session: s, agentId: AgentFixtures.mine, routineId: AgentFixtures.daily)
        await routine.start()
        XCTAssertEqual(routine.runs.value?.map(\.id), ["run1", "run2"])
        let run = RunModel(session: s, routineId: AgentFixtures.daily, runId: "run1")
        await run.start()
        XCTAssertEqual(run.transcript.value?.messages.count, 1)
    }

    // ---- skills, memory, settings --------------------------------------------------------

    func testSkillsSplitOwnAndAppAndTheToggleReReads() async {
        let (s, _) = session()
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: .skills)
        _ = await until { page.skills.value != nil }
        let sections = page.skills.value!.sections
        XCTAssertEqual(sections.own.map(\.key), ["s-own"])
        XCTAssertEqual(sections.app.map(\.key), ["app/shopify/order-lookup"])
        XCTAssertTrue(sections.app[0].appEnabled)
        page.toggleAppSkill(sections.app[0])
        let flipped = await until { page.skills.value?.sections.app.first?.appEnabled == false }
        XCTAssertTrue(flipped)
    }

    func testMemoryTreeGroupsAndASummaryIsReadOnly() async {
        let (s, _) = session()
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: .memory)
        _ = await until { page.memory.value != nil }
        let view = AgentMemory.shared.view(files: page.memory.value!.files, scopes: page.access!.scopes)
        XCTAssertEqual(view.groups[.topics]?.map(\.path), ["project/launch-plan.md"])
        let summary = MemoryFileModel(session: s, agentId: AgentFixtures.mine, path: "checkpoints/t-general.md")
        XCTAssertFalse(summary.editable)
        XCTAssertEqual(summary.threadHandle, "t-general")
        let topic = MemoryFileModel(session: s, agentId: AgentFixtures.mine, path: "project/launch-plan.md")
        XCTAssertEqual(topic.typedEntry?.type, "project")
        XCTAssertEqual(topic.typedEntry?.name, "launch-plan")
    }

    func testSettingsSaveAndAPictureTooLargeIsRefusedBeforeSending() async {
        let (s, _) = session()
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: .settings)
        _ = await until { page.draft != nil }
        page.draft?.displayName = "Ada's helper"
        page.saveSettings()
        _ = await until { !page.saving }
        XCTAssertEqual(page.settings.value?.displayName, "Ada's helper")
        page.setPicture(Data(count: 6 * 1024 * 1024), contentType: "image/png")
        XCTAssertEqual(s.notice?.value, .picture(.tooLarge))
    }

    func testArchiveRefusalShowsTheBlockedLine() async {
        let (s, _) = session()
        let page = AgentPageModel(session: s, handle: "self")
        await page.start(asked: .settings)
        page.archive {}
        let shown = await until { s.notice?.value == .archiveBlocked }
        XCTAssertTrue(shown)
    }

    // ---- links ---------------------------------------------------------------------------

    func testAgentLinksAreAppDestinationsUnderWork() {
        XCTAssertEqual(AppDestination(DestinationAgent(handle: "support", tab: "routines")), .agent(handle: "support", tab: "routines"))
        XCTAssertEqual(AppDestination(DestinationAgent(handle: "self", tab: nil)), .agent(handle: "self", tab: nil))
        let placed = CoreRouting.place([.work, .agent(handle: "self", tab: nil)])
        XCTAssertEqual(placed.tab, .work)
        XCTAssertEqual(placed.path, [.agent(handle: "self", tab: nil)], "back goes to Work")
    }

    /// Capabilities, search chips and add-on names read as people name the app, never its id (walk findings P8-F6, F7).
    func testCapabilitiesAndChipsReadAsNamesNeverIds() {
        XCTAssertEqual(capabilityText("kernel"), "Workspace")
        XCTAssertEqual(capabilityText("mcp_manager"), "Connected services")
        XCTAssertEqual(capabilityText("stock_watch-pro"), "Stock watch pro")
        XCTAssertEqual(SearchLabels.typeChip("finding"), "Social mentions")
        XCTAssertEqual(SearchLabels.app("google-drive"), "Google Drive")
    }
}
