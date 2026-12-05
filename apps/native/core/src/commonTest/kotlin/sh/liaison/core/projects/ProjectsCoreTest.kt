// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.Router

/** The projects core: board and list layout, moves, checklist, deals, time screens, events, links, client calls. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ProjectsCoreTest {
    private fun task(id: String, status: String, position: Double, parent: String? = null, number: Long? = null): String =
        """{"id":"$id","orgId":"o1","projectId":"p1","statusId":"$status","title":"Task $id","position":$position,
            "parentTaskId":${parent?.let { "\"$it\"" } ?: "null"},"number":${number ?: "null"},"blocked":false,"childCount":0,
            "createdAt":"2026-11-01T10:00:00Z","createdBy":"u1","depth":0,"fields":{},"labels":[],"priority":"normal",
            "threadId":"th-$id","updatedAt":"2026-11-02T10:00:00Z"}"""

    private val project: Project = ContractJson.decodeFromString(
        """{"id":"p1","orgId":"o1","name":"Atlas","key":"ATL","keyLocked":true,"checklistOnCards":false,"createdAt":"2026-10-01T00:00:00Z",
            "updatedAt":"2026-11-01T00:00:00Z","fields":[],"ownerId":"u1","owner":{"id":"u1","name":"Ann"},"taskCount":4,"validationLevels":[],
            "statuses":[{"id":"done","label":"Done","order":3,"projectId":"p1","terminal":true},
                        {"id":"todo","label":"To do","order":1,"projectId":"p1","terminal":false},
                        {"id":"doing","label":"Doing","order":2,"projectId":"p1","terminal":false}]}""",
    )

    private val tasks: List<ProjectTask> = listOf(
        task("a", "todo", 2.0, number = 2),
        task("b", "todo", 1.0, number = 1),
        task("c", "doing", 1.0),
        task("a1", "todo", 1.0, parent = "a"),
    ).map { ContractJson.decodeFromString(ProjectTask.serializer(), it) }

    @Test
    fun phoneBoardOpensOnTheFirstLaneHoldingWork() {
        assertEquals(2, ProjectBoard.openingLane(listOf(0, 0, 3, 1)))
        assertEquals(0, ProjectBoard.openingLane(listOf(2, 0, 3)))
        assertEquals(0, ProjectBoard.openingLane(listOf(0, 0)))
        assertEquals(0, ProjectBoard.openingLane(emptyList()))
    }

    @Test
    fun lanesFollowTheStatusOrderAndHoldTopLevelTasksByPosition() {
        val lanes = ProjectBoard.lanes(project, tasks)
        assertEquals(listOf("todo", "doing", "done"), lanes.map { it.status.id })
        assertEquals(listOf("b", "a"), lanes[0].tasks.map { it.id })
        assertEquals(listOf("c"), lanes[1].tasks.map { it.id })
        assertEquals(0, lanes[2].count)
    }

    @Test
    fun theListIsATreeWithSubtasksUnderTheirParent() {
        val rows = ProjectBoard.tree(project, tasks)
        assertEquals(listOf("b" to 0, "a" to 0, "a1" to 1, "c" to 0), rows.map { it.task.id to it.depth })
        assertTrue(rows.first { it.task.id == "a" }.hasChildren)
    }

    @Test
    fun movesInALaneNameTheirNeighbourAndStopAtTheEnds() {
        val lane = ProjectBoard.lanes(project, tasks)[0]
        assertNull(ProjectBoard.moveInLane(lane, "b", up = true))
        assertNull(ProjectBoard.moveInLane(lane, "a", up = false))
        val up = ProjectBoard.moveInLane(lane, "a", up = true)!!
        assertEquals("b", up.beforeTaskId)
        assertEquals("todo", up.statusId)
        val moved = ProjectBoard.applyMove(tasks, "a", up)
        assertEquals(listOf("a", "b"), ProjectBoard.lanes(project, moved)[0].tasks.map { it.id })
    }

    @Test
    fun aMoveToAnotherStatusLandsAtTheEndOfThatLane() {
        val moved = ProjectBoard.applyMove(tasks, "b", ProjectBoard.moveToStatus("doing"))
        assertEquals(listOf("c", "b"), ProjectBoard.lanes(project, moved)[1].tasks.map { it.id })
        assertEquals(listOf("a"), ProjectBoard.lanes(project, moved)[0].tasks.map { it.id })
        assertEquals(listOf("todo", "done"), ProjectBoard.otherStatuses(project, tasks[2]).map { it.id })
    }

    @Test
    fun aRefusedMovePutsBackOnlyTheMovedTaskAndKeepsNewerUpdates() {
        val moved = ProjectBoard.applyMove(tasks, "b", ProjectBoard.moveToStatus("doing"))
        // Meanwhile a refetch brought a colleague's new task and a rename of another one.
        val newer = moved.map { if (it.id == "c") it.copy(title = "Renamed") else it } +
            ContractJson.decodeFromString(ProjectTask.serializer(), task("n", "todo", 5.0))
        val back = ProjectBoard.putBack(newer, tasks, "b")
        assertEquals("todo", back.first { it.id == "b" }.statusId)
        assertEquals(1.0, back.first { it.id == "b" }.position)
        assertEquals("Renamed", back.first { it.id == "c" }.title)
        assertTrue(back.any { it.id == "n" })
        // A task the refetch removed stays removed.
        assertEquals(newer.filter { it.id != "b" }, ProjectBoard.putBack(newer.filter { it.id != "b" }, tasks, "b"))
    }

    @Test
    fun filtersSendTheServersQueryAndKeepOneKeyPerFilter() {
        assertNull(TaskFilter().labelsQuery)
        val f = TaskFilter(release = "2.1", labels = mapOf("g2" to "v2", "g1" to "v1"))
        assertEquals("""{"g2":"v2","g1":"v1"}""", f.labelsQuery)
        assertEquals("r:2.1|l:g1=v1,g2=v2", f.cacheKey)
        assertFalse(f.isEmpty)
    }

    @Test
    fun checklistStatesPerLevelAndTheValidationsBody() {
        val c: TaskChecklist = ContractJson.decodeFromString(
            """{"levels":[{"id":"l1","name":"Dev"},{"id":"l2","name":"QA"}],
                "status":{"blocking":[],"complete":0,"failing":1,"perLevel":[],"total":2},
                "items":[{"id":"i2","taskId":"t","title":"Two","position":2,"checked":false,"createdAt":"x","createdBy":"u","updatedAt":"x","validations":{}},
                         {"id":"i1","taskId":"t","title":"One","position":1,"checked":false,"createdAt":"x","createdBy":"u","updatedAt":"x",
                          "validations":{"l2":{"at":"2026-11-03T09:00:00Z","by":"u2","state":"fail","via":"agent"}}}]}""",
        )
        assertFalse(Checklists.isPlain(c))
        assertEquals(listOf("i1", "i2"), Checklists.items(c).map { it.id })
        val cells = Checklists.cells(c, Checklists.items(c)[0])
        assertEquals(listOf(ChecklistState.NOT_DONE, ChecklistState.FAIL), cells.map { it.state })
        assertTrue(cells[1].attribution!!.byAgent)
        assertEquals(1, Checklists.failing(c))
        assertTrue(Checklists.needsNote(ChecklistState.FAIL))
        val body = Checklists.validationBody("i1", "l2", ChecklistState.FAIL, "  broken on build 12 ").jsonObject["validations"]!!.jsonArray[0].jsonObject
        assertEquals("l2", body["level"]!!.jsonPrimitive.content)
        assertEquals("fail", body["state"]!!.jsonPrimitive.content)
        assertEquals("broken on build 12", body["note"]!!.jsonPrimitive.content)
        val plain = Checklists.validationBody("i1", null, ChecklistState.SUCCESS).jsonObject["validations"]!!.jsonArray[0].jsonObject
        assertEquals("true", plain["checked"]!!.jsonPrimitive.content)
        assertNull(plain["state"])
    }

    private val board: DealBoard = ContractJson.decodeFromString(
        """{"projectId":"p1","closedMonth":"2026-11","timeZone":"UTC","columns":[
            {"statusId":"lead","label":"Lead","count":2,"sums":[{"currency":"USD","sum_minor":2000},{"currency":"EUR","sum_minor":1000}],
             "deals":[{"taskId":"d1","key":"D-1","title":"One","quietDays":0,"amount":{"amountMinor":1000,"currency":"EUR","amountPeriod":"once"}},
                      {"taskId":"d2","key":"D-2","title":"Two","quietDays":4}]},
            {"statusId":"won","label":"Won","count":1,"dealOutcome":"won","sums":[],"deals":[{"taskId":"d3","key":"D-3","title":"Three","closedAt":"2026-11-20"}]},
            {"statusId":"lost","label":"Lost","count":0,"dealOutcome":"lost","sums":[],"deals":[]}]}""",
    )

    @Test
    fun dealsReadTheirAmountQuietTimeAndOutcome() {
        val (count, sums) = Deals.openTotals(board)
        assertEquals(2, count)
        assertEquals(listOf(CurrencySum("EUR", 1000), CurrencySum("USD", 2000)), sums)
        val lead = board.columns[0]
        assertEquals(DealAmount.Of(1000, "EUR", "once"), Deals.amount(board, lead.deals[0]))
        assertEquals(DealAmount.None, Deals.amount(board, lead.deals[1]))
        assertEquals(DealQuiet.ActiveToday, Deals.quiet(lead.deals[0]))
        assertEquals(DealQuiet.QuietFor(4), Deals.quiet(lead.deals[1]))
        assertEquals(true to "2026-11-20", Deals.outcome(board.columns[1], board.columns[1].deals[0]))
        assertTrue(Deals.isLost(board.columns[2]))
        val moved = Deals.applyMove(board, "d2", "lost")
        assertEquals(1, moved.columns[0].count)
        assertEquals(listOf("d2"), moved.columns[2].deals.map { it.taskId })
    }

    @Test
    fun aReaderWithoutDealAccessSeesNoAmount() {
        val noAccess = board.copy(columns = board.columns.map { it.copy(sums = null) })
        assertEquals(DealAmount.NeedsAccess, Deals.amount(noAccess, noAccess.columns[0].deals[0]))
        assertNull(Deals.openTotals(noAccess).second)
    }

    @Test
    fun isoWeeksAndMonthsAcrossYearEnds() {
        assertEquals("2026-W48", ProjectCalendar.isoWeek(CivilDay(2026, 11, 24)))
        assertEquals("2026-W53", ProjectCalendar.isoWeek(CivilDay(2027, 1, 1)))
        assertEquals("2025-W01", ProjectCalendar.isoWeek(CivilDay(2024, 12, 30)))
        assertEquals("2027-W01", ProjectCalendar.nextIsoWeek(CivilDay(2026, 12, 31)))
        assertEquals(4, CivilDay(1970, 1, 1).isoWeekday)
        assertEquals(CivilDay(2024, 3, 1), CivilDay(2024, 2, 28).plusDays(2))
        assertEquals("2027-01", ProjectCalendar.shiftMonth("2026-12", 1))
        assertEquals("2025-12", ProjectCalendar.shiftMonth("2026-01", -1))
        assertEquals(CivilDay(2026, 11, 3), CivilDay.parse("2026-11-03T10:00:00Z"))
    }

    @Test
    fun realtimeFramesOfTheProjectsAppAreRead() {
        fun ev(entity: String, action: String, id: String?, data: String) = RealtimeEvent.Event(
            1,
            WsServerFrameEventPayload(action = action, app = "projects", entity = entity, entityId = id, data = Json.parseToJsonElement(data)),
        )
        assertEquals(ProjectChange.TaskChanged("t1", "p1", "moved"), ProjectChange.of(ev("task", "moved", "t1", """{"id":"t1","projectId":"p1"}""")))
        assertEquals(ProjectChange.TaskChanged("t2", null, "changed"), ProjectChange.of(ev("deal", "changed", "t2", """{"taskId":"t2"}""")))
        assertEquals(ProjectChange.Statuses("p1"), ProjectChange.of(ev("project_status", "reordered", "p1", """{"projectId":"p1"}""")))
        assertEquals(ProjectChange.ProjectChanged("p1", "archived"), ProjectChange.of(ev("project", "archived", "p1", """{"id":"p1"}""")))
        assertEquals(ProjectChange.Labels, ProjectChange.of(ev("label", "updated", "l1", "{}")))
        val other = ProjectChange.TaskChanged("t9", "p2", "updated")
        assertFalse(other.concerns("p1"))
        assertTrue(other.concerns(null))
        assertTrue(other.concernsTask("t9", "p2"))
        assertNull(ProjectChange.of(RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "x", app = "tickets", entity = "task", data = JsonNull))))
    }

    @Test
    fun projectLinksOpenTheirScreenAboveTheirList() {
        assertEquals(Destination.ProjectsHome, Router.parseWebPath("/projects"))
        assertEquals(Destination.Project("p1"), Router.parseWebPath("/projects/p1"))
        assertEquals(Destination.Task("t1"), Router.parseWebPath("/projects/tasks/t1"))
        assertEquals(Destination.ProjectsCapacity, Router.parseWebPath("/projects/capacity"))
        assertEquals(Destination.ProjectTimesheet("p1"), Router.parseWebPath("/projects/timesheet/p1"))
        assertEquals(Destination.ProjectReconcile("r1"), Router.parseWebPath("/projects/reconcile/r1"))
        assertEquals(Destination.ProjectAutomations("p1"), Router.parseWebPath("/projects/automations/p1"))
        assertNull(Router.parseWebPath("/projects/tasks"))
        assertNull(Router.parseWebPath("/projects/tasks/t1/x"))
        assertNull(Router.parseWebPath("/projects/unknown/t1"))
        assertEquals(Destination.Task("t1"), Router.parseCustomScheme("liaison://attention/projects/task/t1"))
        assertEquals(Destination.Project("p1"), Router.parseCustomScheme("liaison://attention/projects/project/p1"))
        assertEquals(listOf(Destination.Work, Destination.ProjectsHome, Destination.Task("t1")), Router.backStackFor(Destination.Task("t1")))
        assertEquals(
            listOf(Destination.Work, Destination.ProjectsHome, Destination.Project("p1"), Destination.ProjectTimesheet("p1")),
            Router.backStackFor(Destination.ProjectTimesheet("p1")),
        )
    }

    @Test
    fun theDirectoryIsReadToItsLastPage() = runTest {
        val row = """{"id":"pX","orgId":"o1","name":"N","key":"K","createdAt":"x","updatedAt":"x","ownerId":"u1","owner":{"id":"u1","name":"Ann"},"taskCount":0}"""
        val server = FakeServer { seen ->
            val cursor = seen.data.url.parameters["cursor"]
            if (cursor == null) json("""{"data":{"items":[${row.replace("pX", "p1")}],"nextCursor":"c2"}}""")
            else json("""{"data":{"items":[${row.replace("pX", "p2")}],"nextCursor":null}}""")
        }
        val client = ProjectsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(listOf("p1", "p2"), client.allProjects().map { it.id })
        assertEquals("exclude", server.seen[0].data.url.parameters["archived"])
        assertEquals("c2", server.seen[1].data.url.parameters["cursor"])
    }

    @Test
    fun createsCarryTheirRequestKeyAndEditsClearWithNull() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/projects/p1/tasks" -> json("""{"data":${task("n1", "todo", 9.0)}}""")
                else -> json("""{"data":{"id":"t1"}}""")
            }
        }
        val client = ProjectsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        client.createTask("p1", " New ", "todo", key = "k-1")
        assertEquals("k-1", server.seen[0].header("Idempotency-Key"))
        assertEquals("New", server.seen[0].bodyString("title"))
        val w = client.update("t1", TaskEdit(assigneeId = Clearable(null), dueDate = Clearable("2026-12-01"), priority = TaskPriority.HIGH))
        assertIs<ProjectWrite.Done>(w)
        val params = server.seen[1].json["params"]!!.jsonObject
        assertEquals("/api/app-tools/projects/update", server.seen[1].path)
        assertEquals(JsonNull, params["assigneeId"])
        assertEquals("2026-12-01", params["dueDate"]!!.jsonPrimitive.content)
        assertEquals("high", params["priority"]!!.jsonPrimitive.content)
        assertNull(params["release"])
    }

    @Test
    fun capacityUndoAndPartialExportsAreAsked() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/app-tools/projects/capacity_move" ->
                    json("""{"data":{"moved":true,"task":{"id":"t1","title":"T"},"from":{"userId":"u1","name":"Ann"},"to":{"userId":"u2","name":"Bo"},"told":["Ann","Bo"],"message":"m"}}""")
                else -> json("""{"data":{"needsConfirm":true,"coverageLine":"Covers 3 of 4 weeks.","message":"x"}}""")
            }
        }
        val client = ProjectsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val move = client.capacityMove("t1", "u2")
        assertEquals("u1", move.undoTo)
        client.capacityMove("t1", null)
        assertEquals(JsonNull, server.seen[1].json["params"]!!.jsonObject["toUserId"])
        val export = client.exportTimesheet("p1", "2026-11", "pdf", acceptPartial = false)
        assertEquals(TimesheetExport.NeedsConfirm("Covers 3 of 4 weeks."), export)
        assertNull(server.seen[2].json["params"]!!.jsonObject["acceptPartial"])
    }

    @Test
    fun checklistWritesAndEditsCarryTheirRequestKey() = runTest {
        val item = """{"id":"i1","taskId":"t1","title":"Check the invoice VAT","details":null,"position":1,"checked":false,"validations":{},"createdAt":"x","updatedAt":"x","createdBy":"u1"}"""
        var replay = false
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/projects/p1/tasks/t1/checklist", "/api/projects/p1/tasks/t1/checklist/validations" ->
                    if (replay) json("""{"data":{}}""") else json("""{"data":{"items":[$item]}}""")
                else -> json("""{"data":{"id":"t1"}}""")
            }
        }
        val client = ProjectsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(1, client.addChecklistItem("p1", "t1", " Check the invoice VAT ", key = "k-add").size)
        assertEquals("k-add", server.seen[0].header("Idempotency-Key"))
        client.setValidation("p1", "t1", "i1", "QA", ChecklistState.FAIL, "Wrong rate on line 3", key = "k-fail")
        assertEquals("k-fail", server.seen[1].header("Idempotency-Key"))
        // A replay (the same key after a lost answer) answers no items: nothing to merge, re-read.
        replay = true
        assertEquals(emptyList(), client.addChecklistItem("p1", "t1", "Check the invoice VAT", key = "k-add"))
        assertEquals(emptyList(), client.setValidation("p1", "t1", "i1", "QA", ChecklistState.FAIL, "Wrong rate on line 3", key = "k-fail"))
        client.update("t1", TaskEdit(title = "T"), key = "k-edit")
        assertEquals("k-edit", server.seen[4].header("Idempotency-Key"))
    }

    @Test
    fun theSameContentKeepsItsKeyAndAnotherContentTakesANewOne() {
        val keys = sh.liaison.core.api.RequestKeys()
        val add = { title: String -> keys.key(ProjectsKeys.checklistAdd("t1"), ProjectsKeys.checklistAddPayload(title)) }
        val first = add("Check the invoice VAT")
        assertEquals(first, add(" Check the invoice VAT "))
        assertTrue(first != add("Another"))
        val fail = { note: String -> keys.key(ProjectsKeys.checklistState("i1", "QA"), ProjectsKeys.checklistStatePayload(ChecklistState.FAIL, note)) }
        val f1 = fail("Wrong rate on line 3")
        assertEquals(f1, fail("Wrong rate on line 3"))
        assertTrue(f1 != keys.key(ProjectsKeys.checklistState("i1", "Beta"), ProjectsKeys.checklistStatePayload(ChecklistState.FAIL, "Wrong rate on line 3")))
        val e1 = keys.key(ProjectsKeys.update("t1"), TaskEdit(title = "A").fingerprint)
        assertEquals(e1, keys.key(ProjectsKeys.update("t1"), TaskEdit(title = "A").fingerprint))
    }

    @Test
    fun aLostReasonIsSentWithOutcomeLostAndReadFromTheAnswer() = runTest {
        var answer = """{"data":{"taskId":"t1","key":"D-1","outcome":"lost","closedAt":"x","statusId":"s9","stage":"Lost","message":"The reason it was lost is now: Went with a cheaper competitor."}}"""
        val server = FakeServer { json(answer) }
        val client = ProjectsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(LostReasonWrite.Saved, client.setLostReason("t1", " Went with a cheaper competitor ", key = "k-lost"))
        val params = server.seen[0].json["params"]!!.jsonObject
        assertEquals("/api/app-tools/projects/deals_update", server.seen[0].path)
        assertEquals("lost", params["outcome"]!!.jsonPrimitive.content)
        assertEquals("Went with a cheaper competitor", params["reason"]!!.jsonPrimitive.content)
        assertEquals("k-lost", server.seen[0].header("Idempotency-Key"))

        answer = """{"data":{"taskId":"t1","outcome":null,"message":"The reason was not saved: it is kept only with outcome lost."}}"""
        assertEquals(
            LostReasonWrite.NotSaved("The reason was not saved: it is kept only with outcome lost."),
            client.setLostReason("t1", "x"),
        )
        answer = """{"data":{"blocked":{"approvalRequestId":"a1"}}}"""
        assertEquals(LostReasonWrite.Pending("a1"), client.setLostReason("t1", "x"))
    }

    @Test
    fun memberNamesPastTheFirstPageAreAskedByTheirIds() = runTest {
        val server = FakeServer { json("""{"data":[{"id":"u9","name":"Zoe","email":"z@x"}],"meta":{"total":250,"limit":200}}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        api.listMembers(limit = 200, ids = listOf("u9", "u10"))
        assertEquals("u9,u10", server.seen[0].data.url.parameters["ids"])
        api.listMembers(q = "zo")
        assertNull(server.seen[1].data.url.parameters["ids"])
    }
}
