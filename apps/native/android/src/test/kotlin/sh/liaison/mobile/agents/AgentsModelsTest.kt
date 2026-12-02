// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import io.ktor.http.HttpStatusCode
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.agents.AgentChange
import sh.liaison.core.agents.AgentTab
import sh.liaison.core.agents.RoutineDraft
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json

/** The agents models: tabs by right, reads that fail say so, keyed creates and Run now, on/off set-style, realtime in place, offline refuses. */
class AgentsModelsTest {
    private val world = AgentWorld()

    @After
    fun tearDown() = world.close()

    private fun pageRoutes() {
        world.server.ok("/api/agents", Ax.AGENTS)
        world.server.ok("/api/agents/${Ax.AGENT_ID}", Ax.agent())
        world.server.ok("/api/agent/skills", Ax.SKILLS)
        world.server.ok("/api/agent/app-skills", Ax.APP_SKILLS)
        world.server.ok("/api/agent/routines", Ax.ROUTINES)
        world.server.ok("/api/agents/${Ax.AGENT_ID}/memory/tree", Ax.MEMORY)
        world.server.ok("/api/agents/${Ax.AGENT_ID}/knowledge", Ax.KNOWLEDGE)
    }

    private fun page() = AgentPageModel(world.deps, "support", world.scope, { world.offline }, { world.notices += it }, now = { 1_764_496_800_000L })

    @Test
    fun aMemberLandsOnOverviewWhenTheLinkAskedForSettings() {
        pageRoutes()
        val model = page()
        model.start(AgentTab.SETTINGS)
        eventually { model.state.value.access != null }
        assertEquals(listOf(AgentTab.OVERVIEW, AgentTab.SKILLS, AgentTab.ROUTINES, AgentTab.MEMORY, AgentTab.KNOWLEDGE), model.state.value.access!!.visibleTabs)
        assertEquals(AgentTab.OVERVIEW, model.state.value.tab)
        // A tab the viewer may not open is never selected.
        model.selectTab(AgentTab.ACTIVITY)
        assertEquals(AgentTab.OVERVIEW, model.state.value.tab)
    }

    @Test
    fun aFailedTabReadIsAProblemNeverAnEmptyList() {
        pageRoutes()
        world.server.fail("/api/agent/skills", HttpStatusCode.InternalServerError, "boom")
        val model = page()
        model.start(AgentTab.SKILLS)
        eventually { !model.state.value.skills.loading }
        assertNull(model.state.value.skills.value)
        assertEquals(AgentProblem.FAILED, model.state.value.skills.problem)
    }

    @Test
    fun aRoutineStatusFramePatchesItsRowAndOnOffSendsTheTargetState() {
        pageRoutes()
        val puts = java.util.Collections.synchronizedList(mutableListOf<String>())
        world.server.routes["/api/agent/routines/r1"] = { req ->
            puts += world.server.bodyOf(req)
            json("""{"data":${Ax.routine("r1", "daily-digest", enabled = false)}}""")
        }
        val model = page()
        model.start(AgentTab.ROUTINES)
        eventually { model.state.value.routines.value?.size == 2 }
        val before = model.state.value.routines.value!![1]
        model.onChange(AgentChange.of(RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "status", app = "kernel", entity = "routine", entityId = "r1", data = Json.parseToJsonElement("""{"routineId":"r1","status":"paused_scope_mismatch","lastRunError":"Paused: missing tickets:write"}"""))))!!)
        assertEquals("paused_scope_mismatch", model.state.value.routines.value!![0].status)
        assertTrue(before === model.state.value.routines.value!![1])
        model.setRoutineEnabled("r1", false)
        eventually { puts.isNotEmpty() }
        assertEquals("""{"enabled":false}""", puts.single())
        world.offline = true
        model.setRoutineEnabled("r1", true)
        assertEquals(AgentNotice.Offline, world.notices.last())
        assertEquals(1, puts.size)
    }

    @Test
    fun runNowAfterALostAnswerSendsTheSameKey() {
        world.server.ok("/api/agent/routines", Ax.ROUTINES)
        world.server.ok("/api/agent/routines/r1/runs", """{"data":[]}""")
        val keys = java.util.Collections.synchronizedList(mutableListOf<String?>())
        var lose = true
        world.server.routes["/api/agent/routines/r1/run-now"] = { req ->
            keys += req.headers["Idempotency-Key"]
            if (lose) {
                lose = false
                throw java.io.IOException("answer lost")
            }
            json("""{"data":{"queued":true,"requestUuid":"q1"}}""", HttpStatusCode.Accepted)
        }
        val model = RoutineModel(world.deps, Ax.AGENT_ID, "r1", world.scope, { world.offline }) { world.notices += it }
        model.start()
        eventually { model.state.value.routine.value != null }
        model.runNow()
        eventually { keys.size == 1 && !model.state.value.running }
        model.runNow()
        eventually { world.notices.contains(AgentNotice.RunQueued) }
        assertEquals(2, keys.size)
        assertEquals(keys[0], keys[1])
    }

    @Test
    fun aNewRoutineSavedAgainAfterALostAnswerIsOneRoutine() {
        world.server.ok("/api/agent/routines/scope-options", """{"data":[{"app":"tickets","scope":"tickets:read"}]}""")
        world.server.ok("/api/credits/models", Ax.MODELS)
        world.server.ok("/api/agent/routines/events", """{"data":[]}""")
        val keys = java.util.Collections.synchronizedList(mutableListOf<String?>())
        world.server.routes["/api/agent/routines"] = { req ->
            keys += req.headers["Idempotency-Key"]
            if (keys.size == 1) throw java.io.IOException("answer lost")
            json("""{"data":{"id":"r9"}}""", HttpStatusCode.Created)
        }
        val model = RoutineFormModel(world.deps, Ax.AGENT_ID, null, world.scope, { world.offline }, { world.notices += it }, now = { 0L })
        model.start()
        model.edit(RoutineDraft(name = "digest", description = "Daily digest", prompt = "Summarize", timezone = "UTC"))
        var made: String? = null
        model.save { made = it }
        eventually { keys.size == 1 && !model.state.value.saving }
        model.save { made = it }
        eventually { made == "r9" }
        assertEquals(keys[0], keys[1])
    }

    @Test
    fun anIncompleteFormIsNeverSent() {
        val model = SkillFormModel(world.deps, Ax.AGENT_ID, null, world.scope, { world.offline }) { world.notices += it }
        model.edit(sh.liaison.core.agents.SkillDraft(name = "Bad Name", description = "d", body = "b"))
        model.save {}
        assertFalse(model.state.value.shown.isEmpty())
        assertTrue(world.server.seen.none { it == "/api/agent/skills" })
    }

    @Test
    fun anAppSkillToggleIsReadBackNotResentBlind() {
        pageRoutes()
        var toggles = 0
        world.server.routes["/api/agent/app-skills/tickets/triage/toggle"] = {
            toggles++
            json("""{"data":{"appName":"tickets","skillName":"triage","enabled":false}}""")
        }
        val model = page()
        model.start(AgentTab.SKILLS)
        eventually { model.state.value.skills.value != null }
        val reads = world.server.seen.count { it == "/api/agent/skills" }
        model.toggleAppSkill(model.state.value.skills.value!!.sections.app.single())
        eventually { world.server.seen.count { it == "/api/agent/skills" } > reads }
        assertEquals(1, toggles)
    }

    @Test
    fun aPictureTooLargeIsRefusedBeforeSending() {
        pageRoutes()
        world.scopes = listOf("kernel")
        val model = page()
        model.start(null)
        eventually { model.state.value.access != null }
        model.setPicture(ByteArray(6 * 1024 * 1024), "image/png")
        assertEquals(AgentNotice.Picture(sh.liaison.core.agents.PictureRefusal.TOO_LARGE), world.notices.last())
        assertTrue(world.server.seen.none { it.endsWith("/avatar") })
    }
}
