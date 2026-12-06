// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.projects.ProjectBoard
import sh.liaison.core.projects.TaskEdit
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json

/** The projects models: moves shown at once and put back, request keys kept, offline refused, gone vs failed. */
class ProjectsModelsTest {
    private val world = ProjectsWorld()

    @After
    fun tearDown() = world.close()

    private fun boardRoutes() {
        world.server.ok("/api/projects/p1", """{"data":${Px.project()}}""")
        world.server.ok("/api/projects/p1/tasks", """{"data":{"items":[${Px.TASKS.joinToString(",")}]}}""")
        world.server.ok("/api/users/me/scopes", """{"data":{}}""")
    }

    private fun projectModel() = ProjectModel(world.deps, "p1", world.scope, { world.offline }) { world.notices += it }

    @Test
    fun aRefusedMovePutsTheBoardBackAndSaysSo() {
        boardRoutes()
        world.server.fail("/api/projects/p1/tasks/2/move", HttpStatusCode.Conflict, "status_closed")
        val model = projectModel()
        runBlocking(world.scope.coroutineContext) { model.load() }
        val before = model.state.value.board.value!!.tasks
        model.move("2", ProjectBoard.moveToStatus("doing"))
        eventually { world.notices.contains(ProjectNotice.MoveFailed) }
        eventually { !model.state.value.busy }
        assertEquals(before, model.state.value.board.value!!.tasks)
    }

    @Test
    fun aMoveIsShownAtOnceAndTheEchoReplacesIt() {
        boardRoutes()
        world.server.routes["/api/projects/p1/tasks/2/move"] = { json("""{"data":${Px.task("2", "doing", 7.0, "Pick the photo set")}}""") }
        val model = projectModel()
        runBlocking(world.scope.coroutineContext) { model.load() }
        model.move("2", ProjectBoard.moveToStatus("doing"))
        eventually { !model.state.value.busy && model.state.value.board.value!!.tasks.first { it.id == "2" }.position == 7.0 }
        assertEquals("doing", model.state.value.board.value!!.tasks.first { it.id == "2" }.statusId)
        assertTrue(world.notices.isEmpty())
    }

    @Test
    fun aCreateSentAgainAfterNoAnswerKeepsItsKey() {
        boardRoutes()
        val model = projectModel()
        runBlocking(world.scope.coroutineContext) { model.load() }
        val keys = java.util.Collections.synchronizedList(mutableListOf<String?>())
        // The server may have run it (a 503 is no answer): the next press sends the same key.
        world.server.routes["/api/projects/p1/tasks"] = { req ->
            if (req.method == io.ktor.http.HttpMethod.Post) {
                keys += req.headers["Idempotency-Key"]
                json("""{"error":{"message":"busy"}}""", HttpStatusCode.ServiceUnavailable)
            } else {
                json("""{"data":{"items":[]}}""")
            }
        }
        model.createTask("New copy", "todo") {}
        eventually { keys.size == 1 && !model.state.value.busy }
        model.createTask("New copy", "todo") {}
        eventually { keys.size == 2 && !model.state.value.busy }
        assertTrue(keys[0] != null)
        assertEquals(keys[0], keys[1])
        // Another title is another request.
        model.createTask("Other copy", "todo") {}
        eventually { keys.size == 3 && !model.state.value.busy }
        assertTrue(keys[2] != keys[0])
    }

    @Test
    fun anOfflineWriteIsRefusedWithAMessage() {
        boardRoutes()
        val model = projectModel()
        runBlocking(world.scope.coroutineContext) { model.load() }
        world.offline = true
        model.move("2", ProjectBoard.moveToStatus("doing"))
        eventually { world.notices.contains(ProjectNotice.Offline) }
        assertTrue(world.server.seen.none { it.endsWith("/move") })
    }

    @Test
    fun aTaskThatIsGoneSaysSoAndAFailureOffersRetry() {
        world.server.fail("/api/app-tools/projects/get", HttpStatusCode.NotFound, "not_found")
        val gone = TaskModel(world.deps, "t9", world.scope, { false }) { world.notices += it }
        runBlocking(world.scope.coroutineContext) { gone.load() }
        assertEquals(LoadProblem.GONE, gone.state.value.task.problem)
        world.server.fail("/api/app-tools/projects/get", HttpStatusCode.InternalServerError, "boom")
        val failed = TaskModel(world.deps, "t8", world.scope, { false }) { world.notices += it }
        runBlocking(world.scope.coroutineContext) { failed.load() }
        assertEquals(LoadProblem.FAILED, failed.state.value.task.problem)
        assertNull(failed.state.value.task.value)
    }

    @Test
    fun aTaskLinkFindsItsProjectThenReadsTheTask() {
        world.server.ok("/api/app-tools/projects/get", """{"data":{"id":"1","projectId":"p1","title":"x"}}""")
        world.server.ok("/api/projects/p1/tasks/1", """{"data":${Px.DETAIL.let { sh.liaison.core.contract.ContractJson.encodeToString(sh.liaison.core.projects.TaskDetail.serializer(), it) }}}""")
        world.server.ok("/api/projects/p1", """{"data":${Px.project()}}""")
        world.server.ok("/api/projects/p1/tasks/1/checklist", """{"data":${sh.liaison.core.contract.ContractJson.encodeToString(sh.liaison.core.projects.TaskChecklist.serializer(), Px.CHECKLIST)}}""")
        val model = TaskModel(world.deps, "1", world.scope, { false }) { world.notices += it }
        runBlocking(world.scope.coroutineContext) { model.load() }
        val snap = model.state.value.task.value!!
        assertEquals("p1", snap.project.id)
        assertEquals(3, snap.checklist!!.items.size)
    }

    @Test
    fun anEditWithoutTheWriteScopeIsNotSent() {
        world.server.ok("/api/app-tools/projects/get", """{"data":{"id":"1","projectId":"p1"}}""")
        val model = TaskModel(world.deps, "1", world.scope, { false }) { world.notices += it }
        model.edit(TaskEdit(blocked = true))
        Thread.sleep(200)
        assertTrue(world.server.seen.none { it == "/api/app-tools/projects/update" })
    }

    private fun taskRoutes(w: ProjectsWorld) {
        w.server.ok("/api/app-tools/projects/get", """{"data":{"id":"1","projectId":"p1","title":"x"}}""")
        w.server.ok("/api/projects/p1/tasks/1", """{"data":${sh.liaison.core.contract.ContractJson.encodeToString(sh.liaison.core.projects.TaskDetail.serializer(), Px.DETAIL)}}""")
        w.server.ok("/api/projects/p1", """{"data":${Px.project()}}""")
        w.server.ok("/api/projects/p1/tasks/1/checklist", """{"data":${sh.liaison.core.contract.ContractJson.encodeToString(sh.liaison.core.projects.TaskChecklist.serializer(), Px.CHECKLIST)}}""")
    }

    @Test
    fun aChecklistThatFailsToLoadIsNeverShownAsNoChecklist() {
        taskRoutes(world)
        world.server.fail("/api/projects/p1/tasks/1/checklist", HttpStatusCode.InternalServerError, "boom")
        val model = TaskModel(world.deps, "1", world.scope, { false }) { world.notices += it }
        runBlocking(world.scope.coroutineContext) { model.load() }
        assertNull(model.state.value.task.value!!.checklist)
        assertEquals(LoadProblem.FAILED, model.state.value.checklistProblem)
        // Once it loads, then fails again: the list shown stays, with the problem.
        taskRoutes(world)
        runBlocking(world.scope.coroutineContext) { model.load() }
        assertNull(model.state.value.checklistProblem)
        world.server.fail("/api/projects/p1/tasks/1/checklist", HttpStatusCode.GatewayTimeout, "timeout")
        runBlocking(world.scope.coroutineContext) { model.load() }
        assertEquals(3, model.state.value.task.value!!.checklist!!.items.size)
        assertEquals(LoadProblem.FAILED, model.state.value.checklistProblem)
    }

    @Test
    fun aChecklistAddSentAgainAfterNoAnswerKeepsItsKeyAndClearsOnlyOnceSaved() {
        val w = ProjectsWorld(listOf("*"))
        try {
            taskRoutes(w)
            val keys = java.util.Collections.synchronizedList(mutableListOf<String?>())
            var answer = HttpStatusCode.ServiceUnavailable
            w.server.routes["/api/projects/p1/tasks/1/checklist"] = { req ->
                if (req.method == io.ktor.http.HttpMethod.Post) {
                    keys += req.headers["Idempotency-Key"]
                    if (answer == HttpStatusCode.OK) json("""{"data":{}}""") else json("""{"error":{"message":"busy"}}""", answer)
                } else {
                    json("""{"data":${sh.liaison.core.contract.ContractJson.encodeToString(sh.liaison.core.projects.TaskChecklist.serializer(), Px.CHECKLIST)}}""")
                }
            }
            val model = TaskModel(w.deps, "1", w.scope, { false }) { w.notices += it }
            model.start()
            eventually { model.state.value.task.value != null && model.state.value.permissions.tasksWrite }
            var cleared = 0
            model.addChecklistItem("Check the invoice VAT") { cleared++ }
            eventually { keys.size == 1 && !model.state.value.busy }
            assertEquals(0, cleared)
            answer = HttpStatusCode.OK
            model.addChecklistItem("Check the invoice VAT") { cleared++ }
            eventually { keys.size == 2 && !model.state.value.busy && cleared == 1 }
            assertTrue(keys[0] != null)
            assertEquals(keys[0], keys[1])
            // Answered: the next add is a new request.
            model.addChecklistItem("Check the invoice VAT") { cleared++ }
            eventually { keys.size == 3 && !model.state.value.busy }
            assertTrue(keys[2] != keys[0])
        } finally {
            w.close()
        }
    }

    @Test
    fun aFailNoteSentAgainKeepsItsKeyAndAnEditCarriesOne() {
        val w = ProjectsWorld(listOf("*"))
        try {
            taskRoutes(w)
            val keys = java.util.Collections.synchronizedList(mutableListOf<String?>())
            w.server.routes["/api/projects/p1/tasks/1/checklist/validations"] = { req ->
                keys += req.headers["Idempotency-Key"]
                json("""{"error":{"message":"busy"}}""", HttpStatusCode.BadGateway)
            }
            w.server.routes["/api/app-tools/projects/update"] = { req ->
                keys += req.headers["Idempotency-Key"]
                json("""{"data":{"blocked":{"approvalRequestId":"a1"}}}""")
            }
            val model = TaskModel(w.deps, "1", w.scope, { false }) { w.notices += it }
            model.start()
            eventually { model.state.value.task.value != null && model.state.value.permissions.tasksWrite }
            var closed = 0
            repeat(2) {
                model.setState("i3", "l2", sh.liaison.core.projects.ChecklistState.FAIL, "Wrong rate on line 3") { closed++ }
                eventually { keys.size == it + 1 && !model.state.value.busy }
            }
            assertEquals(0, closed)
            assertTrue(keys[0] != null)
            assertEquals(keys[0], keys[1])
            model.edit(TaskEdit(blocked = true))
            eventually { keys.size == 3 && !model.state.value.busy }
            assertTrue(keys[2] != null)
            eventually { w.notices.contains(ProjectNotice.Pending) }
        } finally {
            w.close()
        }
    }

    @Test
    fun aLostReasonIsSentWithOutcomeLostAndSavedOnlyWhenTheDealIsLost() {
        boardRoutes()
        val bodies = java.util.Collections.synchronizedList(mutableListOf<String>())
        var lost = true
        world.server.routes["/api/app-tools/projects/deals_update"] = { req ->
            bodies += world.server.bodyOf(req)
            if (lost) json("""{"data":{"taskId":"d1","outcome":"lost","message":"The reason it was lost is now: x."}}""")
            else json("""{"data":{"taskId":"d1","outcome":null,"message":"The reason was not saved: it is kept only with outcome lost."}}""")
        }
        val model = projectModel()
        model.saveLostReason("d1", "Went with a cheaper competitor")
        eventually { world.notices.contains(ProjectNotice.LostReasonSaved) }
        assertTrue(bodies.single().contains("\"outcome\":\"lost\""))
        assertTrue(bodies.single().contains("Went with a cheaper competitor"))
        lost = false
        model.saveLostReason("d1", "Another reason")
        eventually { world.notices.contains(ProjectNotice.LostReasonFailed) }
    }

    private fun capacityModel() = CapacityModel(world.deps, world.scope, { world.offline }, { world.notices += it }) { next -> if (next) "2026-W50" else "2026-W49" }

    @Test
    fun capacityWithNoProjectUsingTimeAndBudgetsIsTheOffStateNotAFailure() {
        world.server.fail("/api/app-tools/projects/capacity_get", HttpStatusCode.Conflict, "feature_off")
        val model = capacityModel()
        model.load()
        eventually { !model.state.value.capacity.loading }
        assertTrue(model.state.value.off)
        assertNull(model.state.value.capacity.problem)
    }

    @Test
    fun capacityTheServerDidNotAnswerStaysAFailure() {
        world.server.fail("/api/app-tools/projects/capacity_get", HttpStatusCode.ServiceUnavailable, "unavailable")
        val model = capacityModel()
        model.load()
        eventually { !model.state.value.capacity.loading }
        assertEquals(false, model.state.value.off)
        assertEquals(LoadProblem.FAILED, model.state.value.capacity.problem)
    }
}
