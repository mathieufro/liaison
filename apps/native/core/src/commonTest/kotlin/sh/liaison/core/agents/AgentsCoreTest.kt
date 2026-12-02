// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.noContent
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.Router

/** The agent page core: who sees which tab, schedules and next runs, statuses, keyed creates, realtime patches, links. */
class AgentsCoreTest {
    private val member = listOf("kernel:skills:read", "kernel:routines:read", "kernel:agent:memory:read", "kernel:threads:write")

    // ---- access --------------------------------------------------------------------------

    @Test
    fun aMemberSeesFiveTabsAndTheOwnerAndAdminSeeSeven() {
        val role = AgentAccess(AgentKind.ROLE, null, "u1", member)
        assertEquals(listOf(AgentTab.OVERVIEW, AgentTab.SKILLS, AgentTab.ROUTINES, AgentTab.MEMORY, AgentTab.KNOWLEDGE), role.visibleTabs)
        assertFalse(role.canCreateSkill)
        assertTrue(role.canCorrespond)

        val owner = AgentAccess(AgentKind.PERSONAL, "u1", "u1", member + "kernel:skills:write" + "kernel:routines:write")
        assertEquals(AgentTab.entries, owner.visibleTabs)
        assertTrue(owner.canCreateSkill && owner.canCreateRoutine && owner.showsTemplates)
        assertFalse(owner.canArchive)

        val admin = AgentAccess(AgentKind.ROLE, null, "u9", listOf("kernel"))
        assertEquals(AgentTab.entries, admin.visibleTabs)
        assertTrue(admin.canArchive)
    }

    @Test
    fun aTabWithoutItsScopeIsAbsentAndALinkToItLandsOnOverview() {
        val bare = AgentAccess(AgentKind.ROLE, null, "u1", emptyList())
        assertEquals(listOf(AgentTab.OVERVIEW, AgentTab.KNOWLEDGE), bare.visibleTabs)
        assertEquals(AgentTab.OVERVIEW, bare.landingTab(AgentTab.SETTINGS))
        assertEquals(AgentTab.KNOWLEDGE, bare.landingTab(AgentTab.KNOWLEDGE))
        // Another person's personal agent: its memory is not this member's.
        val colleague = AgentAccess(AgentKind.PERSONAL, "u2", "u1", member)
        assertFalse(AgentTab.MEMORY in colleague.visibleTabs)
        assertFalse(AgentTab.SETTINGS in colleague.visibleTabs)
    }

    @Test
    fun aSystemAgentOrAnUnknownKindTakesNoMessage() {
        assertFalse(AgentAccess(AgentKind.SYSTEM, null, "u1", member).canCorrespond)
        assertFalse(AgentAccess(null, null, "u1", member).canCorrespond)
        assertFalse(AgentAccess(AgentKind.SYSTEM, null, "u1", member).canAddToChannel)
    }

    // ---- schedules -----------------------------------------------------------------------

    @Test
    fun presetsReadBackAndUnknownCronsStayCustom() {
        assertEquals(CronShape(SchedulePreset.WEEKDAYS, 9, 0), RoutineSchedule.shapeOf("0 9 * * 1-5"))
        assertEquals(CronShape(SchedulePreset.WEEKLY, 14, 30, 3), RoutineSchedule.shapeOf("30 14 * * 3"))
        assertEquals(SchedulePreset.MONTHLY, RoutineSchedule.shapeOf("0 8 1 * *").preset)
        assertEquals(SchedulePreset.CUSTOM, RoutineSchedule.shapeOf("*/15 * * * *").preset)
        for (p in listOf(SchedulePreset.DAILY, SchedulePreset.WEEKDAYS, SchedulePreset.WEEKLY, SchedulePreset.MONTHLY)) {
            val cron = RoutineSchedule.cronOf(p, 7, 5, 2)!!
            assertEquals(p, RoutineSchedule.shapeOf(cron).preset)
        }
        assertNull(RoutineSchedule.cronOf(SchedulePreset.CUSTOM, 9, 0))
    }

    @Test
    fun aScheduleReadsInWordsNeverAsCron() {
        assertEquals(ScheduleText.Weekdays(9, 0), RoutineSchedule.text("recurring", "0 9 * * 1-5", null, null))
        assertEquals(ScheduleText.Custom("*/15 * * * *"), RoutineSchedule.text("recurring", "*/15 * * * *", null, null))
        assertEquals(ScheduleText.WhenEvent("Tickets: ticket created"), RoutineSchedule.text("event", null, null, "tickets:ticket:created"))
        assertEquals(ScheduleText.WhenAnyEvent, RoutineSchedule.text("event", null, null, null))
        assertEquals(ScheduleText.OnceAt(1796378400000), RoutineSchedule.text("scheduled", null, "2026-12-04T10:00:00.000Z", null))
        assertEquals(ScheduleText.None, RoutineSchedule.text("recurring", "", null, null))
    }

    @Test
    fun theNextRunFollowsTheRoutinesZoneAndASwitchedOffRoutineHasNone() {
        val friday11Paris = 1796378400000L // 2026-12-04T10:00Z
        // Weekdays 09:00 Paris after Friday 11:00 -> Monday 09:00 Paris (08:00Z).
        assertEquals(1796630400000L, RoutineSchedule.nextFire(true, "recurring", "0 9 * * 1-5", "Europe/Paris", friday11Paris))
        // Daily 09:00 Paris before 09:00 that day -> the same day.
        assertEquals(1796371200000L, RoutineSchedule.nextFire(true, "recurring", "0 9 * * *", "Europe/Paris", 1796367600000L))
        assertNull(RoutineSchedule.nextFire(false, "recurring", "0 9 * * *", "Europe/Paris", friday11Paris))
        assertNull(RoutineSchedule.nextFire(true, "event", null, null, friday11Paris))
        assertNull(RoutineSchedule.nextFire(true, "recurring", "*/5 * * * *", "UTC", friday11Paris))
    }

    @Test
    fun statusesReadTheWebsWordsAndNoCreditsIsKnown() {
        assertEquals("kernel.agents.status.pausedNoCredits", RoutineStatus.routineKey("paused_no_credits"))
        assertEquals("kernel.agents.status.waitingMailbox", RoutineStatus.runKey("waiting_mailbox"))
        assertNull(RoutineStatus.routineKey("brand_new"))
        assertEquals("brand new", RoutineStatus.humanize("brand_new"))
        assertTrue(RoutineStatus.isNoCredits("skipped_no_credits"))
        assertEquals("Paused: missing tickets:write", RoutineStatus.stoppedReason(" Paused: missing tickets:write "))
        assertNull(RoutineStatus.stoppedReason("  "))
    }

    // ---- lists ---------------------------------------------------------------------------

    @Test
    fun routinesGroupRunningThenSwitchedOffDoneLast() {
        val rs = listOf(
            AgentFixtures.routineItem(AgentFixtures.routine("r1", "zeta")),
            AgentFixtures.routineItem(AgentFixtures.routine("r2", "alpha", status = "completed")),
            AgentFixtures.routineItem(AgentFixtures.routine("r3", "beta", enabled = false, status = "paused_user")),
            AgentFixtures.routineItem(AgentFixtures.routine("r4", "gamma")),
        )
        val sections = Routines.sections(rs, 1796378400000L)
        assertEquals(listOf(RoutineGroup.RUNNING, RoutineGroup.SWITCHED_OFF), sections.map { it.group })
        assertEquals(listOf("r4", "r1", "r2"), sections[0].rows.map { it.id })
        assertNull(sections[1].rows.single().nextRunAt)
        // One group draws no header.
        assertNull(Routines.sections(rs.filter { it.enabled }, 0).single().group)
    }

    @Test
    fun aRealtimeStatusPatchesOnlyItsRow() {
        val rs = listOf(AgentFixtures.routineItem(AgentFixtures.routine("r1", "a")), AgentFixtures.routineItem(AgentFixtures.routine("r2", "b")))
        val frame = event("routine", "status", "r1", """{"routineId":"r1","status":"paused_no_credits","lastRunError":null,"ranAt":"2026-12-02T08:00:00Z"}""")
        val change = AgentChange.of(frame)
        assertIs<AgentChange.RoutineStatus>(change)
        val after = Routines.apply(rs, change)
        assertEquals("paused_no_credits", after[0].status)
        assertSame(rs[1], after[1])
        val done = AgentChange.of(event("routine", "run_completed", "r2", """{"routineId":"r2","run":{"id":"x","routineId":"r2","ranAt":"2026-12-02T09:00:00Z","status":"failed"}}"""))
        assertEquals("failed", Routines.apply(rs, done!!)[1].lastRunStatus)
        assertEquals(AgentChange.RoutineEnabled("r1", false), AgentChange.of(event("routine", "update", "r1", """{"id":"r1","routineId":"r1","enabled":false,"name":"a"}""")))
        assertEquals(AgentChange.SkillUpdated("s1"), AgentChange.of(event("skill", "updated", "s1", """{"skillId":"s1"}""")))
        assertNull(AgentChange.of(event("dashboard", "update", "d1", "{}")))
    }

    @Test
    fun skillsSplitIntoTheAgentsOwnAndAppSkillsWithTheirOnOff() {
        val skills = Json.decodeFromString(sh.liaison.core.contract.Envelope.serializer(kotlinx.serialization.builtins.ListSerializer(sh.liaison.core.contract.ListSkillsDataItem.serializer())), AgentFixtures.SKILLS).data
        val app = Json.decodeFromString(sh.liaison.core.contract.Envelope.serializer(kotlinx.serialization.builtins.ListSerializer(sh.liaison.core.contract.ListAppSkillsDataItem.serializer())), AgentFixtures.APP_SKILLS).data
        val s = SkillSections.of(skills, app)
        assertEquals(listOf("s1"), s.own.map { it.key })
        assertEquals("app/tickets/triage", s.app.single().key)
        assertFalse(s.app.single().appEnabled)
        assertTrue(s.grouped)
    }

    @Test
    fun formsSayWhatStopsASave() {
        assertEquals(listOf(SkillProblem.INCOMPLETE), SkillDraft("a", "", "b").problems())
        assertEquals(listOf(SkillProblem.NAME), SkillDraft("Draft Reply", "d", "b").problems())
        assertTrue(SkillDraft("draft-reply", "d", "b", "shipping").problems().isEmpty())
        val now = 1796378400000L
        val r = RoutineDraft(name = "n", description = "d", prompt = "p", time = "25:00")
        assertEquals(listOf(RoutineProblem.TIME), r.problems(now))
        assertEquals("30 7 * * 1-5", r.copy(time = "07:30", preset = SchedulePreset.WEEKDAYS).cron)
        assertEquals(listOf(RoutineProblem.TIME), r.copy(trigger = RoutineTrigger.ONCE, runAt = "2026-12-01T09:00:00Z").problems(now))
        assertEquals(listOf(RoutineProblem.EVENT), r.copy(trigger = RoutineTrigger.EVENT).problems(now))
        assertEquals(listOf(MemoryProblem.NAME), MemoryDraft(name = "Bad Name", description = "d", content = "c").problems())
        assertTrue(NewAgentDraft("Sales", "@Sales").canCreate)
        assertEquals("@sales", NewAgentDraft("Sales", "Sales").wireHandle)
        assertEquals(PictureRefusal.TOO_LARGE, AgentPicture.refusal("image/png", 6L * 1024 * 1024))
        assertEquals(PictureRefusal.UNSUPPORTED, AgentPicture.refusal("image/svg+xml", 10))
    }

    @Test
    fun anEditedRoutineSendsTheWholeFormAndANewOneIsTheAgents() {
        val r = AgentFixtures.routineItem(AgentFixtures.routine("r1", "digest", cron = "15 8 * * 2"))
        val draft = RoutineDraft.of(r, "UTC")
        assertEquals(SchedulePreset.WEEKLY, draft.preset)
        assertEquals("08:15", draft.time)
        assertEquals("15 8 * * 2", draft.update().cron)
        assertEquals("Europe/Paris", draft.update().timezone)
        val create = draft.create(AgentFixtures.AGENT_ID)
        assertEquals(AgentFixtures.AGENT_ID, create.ownerAgentId)
        assertEquals("recurring", create.kind?.wire)
    }

    // ---- client --------------------------------------------------------------------------

    @Test
    fun createsCarryTheirKeyAndAReplayAnswersTheId() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/agent/routines" -> json("""{"data":{"id":"r9"}}""", HttpStatusCode.Created, "Idempotent-Replay" to "true")
                "/api/agent/skills" -> json("""{"data":{"id":"s9"}}""", HttpStatusCode.Created)
                "/api/agent/memories" -> json("""{"data":{}}""", HttpStatusCode.Created)
                "/api/agent/routines/r1/run-now" -> json("""{"data":{"queued":true,"requestUuid":"q1"}}""", HttpStatusCode.Accepted)
                else -> error(HttpStatusCode.NotFound, "not_found")
            }
        }
        val client = AgentsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val draft = RoutineDraft(name = "n", description = "d", prompt = "p")
        assertEquals("r9", client.createRoutine(AgentFixtures.AGENT_ID, draft, "k-1"))
        assertEquals("k-1", server.seen[0].header("Idempotency-Key"))
        assertEquals(AgentFixtures.AGENT_ID, server.seen[0].bodyString("ownerAgentId"))
        assertEquals("s9", client.createSkill(AgentFixtures.AGENT_ID, SkillDraft("a", "b", "c"), "k-2"))
        assertEquals("personal", server.seen[1].bodyString("visibility"))
        client.createMemory(MemoryDraft(name = "fmt", description = "d", content = "c"), "k-3")
        assertEquals("k-3", server.seen[2].header("Idempotency-Key"))
        assertTrue(client.runNow("r1", "k-4"))
        assertEquals("k-4", server.seen[3].header("Idempotency-Key"))
        // A delete answered 404 is done.
        client.deleteRoutine("gone")
    }

    @Test
    fun onOffSendsTheTargetStateAndAnArchiveRefusalIsBlocked() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/agent/routines/r1" -> json("""{"data":${AgentFixtures.routine("r1", "a", enabled = false).replace("\"lastRun\":{\"id\":\"run-r1\",\"ranAt\":\"2026-12-01T08:00:00Z\",\"status\":\"succeeded\"}", "\"x\":1")}}""")
                "/api/agents/${AgentFixtures.AGENT_ID}/archive" -> error(HttpStatusCode.Conflict, "agent_owns_assets", extra = ""","details":{"blocked":true}""")
                else -> noContent()
            }
        }
        val client = AgentsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        client.setEnabled("r1", false)
        assertEquals("false", server.seen[0].json["enabled"].toString())
        assertEquals(1, server.seen[0].json.jsonObject.size)
        assertEquals(ArchiveOutcome.Blocked, client.archive(AgentFixtures.AGENT_ID))
    }

    @Test
    fun aLinkOpensTheAgentByHandleSelfOrId() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/agents" -> json(AgentFixtures.AGENTS)
                "/api/agents/${AgentFixtures.AGENT_ID}" -> json(AgentFixtures.agent())
                "/api/agents/${AgentFixtures.PERSONAL_ID}" -> json(AgentFixtures.agent(AgentFixtures.PERSONAL_ID, "personal", "u1"))
                else -> error(HttpStatusCode.NotFound, "not_found")
            }
        }
        val client = AgentsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(AgentFixtures.AGENT_ID, client.open("support").id)
        assertEquals(AgentFixtures.AGENT_ID, client.open("@support").id)
        assertEquals(AgentKind.PERSONAL, client.open("self").kind)
        assertEquals(listOf("Ada's agent", "Support"), client.directory().map { it.displayName })
    }

    // ---- links ---------------------------------------------------------------------------

    @Test
    fun agentLinksOpenTheirTabUnderWork() {
        assertEquals(Destination.Agent(), Router.parseWebPath("/agents"))
        assertEquals(Destination.Agent("support"), Router.parseWebPath("/agents/support"))
        assertEquals(Destination.Agent("support", "routines"), Router.parseWebPath("/agents/@support/routines"))
        assertNull(Router.parseWebPath("/agents/support/unknown"))
        assertNull(Router.parseWebPath("/agents/a/b/c"))
        assertNull(Router.parseWebPath("/agents/bad%20handle"))
        assertEquals(listOf(Destination.Work, Destination.Agent("support")), Router.backStackFor(Destination.Agent("support")))
        assertEquals(AgentTab.ROUTINES, AgentTab.ofPath("routines"))
        assertEquals(AgentTab.OVERVIEW, AgentTab.ofPath(null))
    }

    @Test
    fun activityPagesByTheOldestRowAndKeepsEachRowOnce() {
        val item = { at: String -> Json.decodeFromString(sh.liaison.core.contract.GetAgentActivityDataItem.serializer(), """{"at":"$at","kind":"turn","runLocation":"node","summary":"Replied","summaryKey":"message_create","threadId":"t1"}""") }
        val first = ActivityPages().loaded(List(ActivityPages.PAGE) { item("2026-12-0${it % 9 + 1}T00:00:${it.toString().padStart(2, '0')}Z") })
        assertTrue(first.hasMore)
        val more = first.appended(listOf(item("2026-11-01T00:00:00Z"), first.rows.first().item))
        assertEquals(ActivityPages.PAGE + 1, more.rows.size)
        assertFalse(more.hasMore)
        assertEquals("kernel.agentUi.activity.message_create", more.rows.first().labelKey)
        assertTrue(more.rows.first().onComputer)
    }

    @Test
    fun memoryShowsFourGroupsHidesUncoveredRowsAndKeepsSummariesReadOnly() {
        val f = { path: String, scopes: String -> Json.decodeFromString(sh.liaison.core.contract.GetAgentMemoryTreeDataFilesItem.serializer(), """{"path":"$path","name":"n","description":"d","type":"t","modified":"2026-12-01","requiredScopes":[$scopes],"sourceKind":"agent"}""") }
        val files = listOf(f("MEMORY.md", ""), f("project/fmt.md", ""), f("episodes/t-1/2026-12-01.md", ""), f("checkpoints/t-1.md", ""), f("reference/pay.md", "\"invoicing:read\""))
        val view = AgentMemory.view(files, listOf("kernel"))
        assertEquals(MemoryGroup.entries, view.groups.keys.toList())
        assertEquals(listOf("project/fmt.md"), view.groups[MemoryGroup.TOPICS]!!.map { it.path })
        assertEquals(1, view.hidden)
        assertFalse(AgentMemory.editable("checkpoints/t-1.md"))
        assertEquals("t-1", AgentMemory.threadHandleOf("episodes/t-1/2026-12-01.md"))
        assertEquals("project" to "fmt", AgentMemory.typedEntry("project/fmt.md"))
        assertNull(AgentMemory.typedEntry("episodes/t-1/x.md"))
    }

    private fun event(entity: String, action: String, id: String, data: String) =
        RealtimeEvent.Event(1, WsServerFrameEventPayload(action = action, app = "kernel", entity = entity, entityId = id, data = Json.parseToJsonElement(data)))
}
