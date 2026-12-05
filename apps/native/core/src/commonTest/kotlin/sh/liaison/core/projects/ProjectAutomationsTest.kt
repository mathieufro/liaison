// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.contract.CreateRoutineRequestKind
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.core.contract.ListRoutinesDataItem

/** app-tab:projects:automations on both apps: the project's routines and the template prefill. */
class ProjectAutomationsTest {
    private val project = "0b6f0c3e-1c1a-4c33-9d64-1f1f1f1f1f1f"

    private fun row(id: String, name: String, projectId: String?) = Json { ignoreUnknownKeys = true }.decodeFromString(
        ListRoutinesDataItem.serializer(),
        """{"id":"$id","name":"$name","approver":"owner","canWrite":true,"createdAt":"2026-12-01T00:00:00Z","createdByActorType":"user",
            "description":"d","enabled":true,"followUp":false,"kind":"event","orgId":"o","ownerUserId":"u","prompt":"p","runsOn":"server",
            "scopes":[],"sourceKind":"user","status":"active","updatedAt":"2026-12-01T00:00:00Z","visibility":"mine"
            ${projectId?.let { ""","eventFilter":{"projectId":"$it"}""" } ?: ""}}""",
    )

    private fun template(flow: String, filter: String?) = Json.decodeFromString(
        ListRoutineTemplatesDataItem.serializer(),
        """{"appName":"projects","description":"Assign when a status is reached","enabled":false,"event":"projects:task:status_changed",
            "kind":"event","templateKey":"assign-on-status","flow":$flow${filter?.let { ""","eventFilter":$it""" } ?: ""}}""",
    )

    @Test
    fun theProjectsAutomationsAreItsOwnOrSharedRoutinesThatNameIt() {
        val mine = listOf(row("r2", "zeta", project.uppercase()), row("r1", "alpha", "other"))
        val shared = listOf(row("r2", "zeta", project), row("r3", "beta", project), row("r4", "none", null))
        assertEquals(listOf("r3", "r2"), ProjectAutomations.forProject(mine, shared, project).map { it.id })
    }

    @Test
    fun onlyTheProjectsAppsFlowTemplatesAreOffered() {
        val t = template("""{"steps":[]}""", null)
        val other = t.copy(appName = "tickets")
        val noFlow = t.copy(flow = null)
        assertEquals(listOf(t), ProjectAutomations.templates(listOf(t, other, noFlow)))
        assertEquals("projects.automations.template_assign_on_status", ProjectAutomations.templateTitleKey("assign-on-status"))
    }

    @Test
    fun aTemplateIsFilledForTheProjectAndAMissingStatusIsChosenLater() {
        val t = template(
            """{"steps":[{"kind":"assign","statusIds":["{{status:Done}}","{{status:Review}}"]}]}""",
            """{"projectId":"{{projectId}}","toStatusId":"{{status:In progress}}"}""",
        )
        val d = ProjectAutomations.draft(t, project, "Website", listOf(AutomationStatus("s-done", "done")), "When a status is reached, assign", 1_700_000_000_000)
        assertEquals(project, d.eventFilter!!["projectId"]!!.jsonPrimitive.content)
        assertEquals("", d.eventFilter!!["toStatusId"]!!.jsonPrimitive.content)
        val ids = d.flow["steps"]!!.jsonArray[0].jsonObject["statusIds"]!!.jsonArray
        assertEquals(listOf("s-done"), ids.map { it.jsonPrimitive.content }, "the entry for a missing status is dropped")
        assertEquals(listOf("Review", "In progress"), ProjectAutomations.missingStatuses(d), "the flow first, then the event filter")
        assertEquals(AutomationProblem.MISSING_STATUSES, ProjectAutomations.problem(d))
        assertEquals("When a status is reached, assign · Website", d.title)
        assertTrue(d.name.startsWith("assign-on-status-website-"))

        val chosen = ProjectAutomations.choose(ProjectAutomations.choose(d, "In progress", "s-doing"), "Review", "s-review")
        assertEquals("s-doing", chosen.eventFilter!!["toStatusId"]!!.jsonPrimitive.content)
        val after = chosen.flow["steps"]!!.jsonArray[0].jsonObject["statusIds"]!!.jsonArray
        assertEquals(listOf("s-done", "s-review"), after.map { it.jsonPrimitive.content })
        assertTrue(ProjectAutomations.missingStatuses(chosen).isEmpty())
        assertNull(ProjectAutomations.problem(chosen))

        val req = ProjectAutomations.request(chosen)
        assertEquals(CreateRoutineRequestKind.EVENT, req.kind)
        assertEquals(true, req.enabled)
        assertEquals(chosen.flow, JsonObject(req.flow!!))
    }

    @Test
    fun aDraftNeedsANameAndADescription() {
        val d = ProjectAutomations.draft(template("""{"steps":[]}""", null), project, "W", emptyList(), "T", 0)
        assertEquals(AutomationProblem.NAME_REQUIRED, ProjectAutomations.problem(d.copy(title = " ")))
        assertEquals(AutomationProblem.DESCRIPTION_REQUIRED, ProjectAutomations.problem(d.copy(description = "")))
        assertTrue(JsonArray(emptyList()).isEmpty())
    }

    @Test
    fun theLastRunLineReadsTheRowsLastRun() {
        assertNull(ProjectAutomations.lastRun(row("r", "n", project)))
        val ran = row("r", "n", project).copy(lastRunAt = "2026-12-04T10:00:00Z", lastRunStatus = "succeeded")
        assertEquals(AutomationLastRun("2026-12-04T10:00:00Z", "succeeded"), ProjectAutomations.lastRun(ran))
    }
}
