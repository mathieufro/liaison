// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.projects.BoardSnapshot
import sh.liaison.core.projects.Capacity
import sh.liaison.core.projects.DealBoard
import sh.liaison.core.projects.InvolvedTask
import sh.liaison.core.projects.Project
import sh.liaison.core.projects.ProjectPermissions
import sh.liaison.core.projects.ProjectRow
import sh.liaison.core.projects.ProjectTask
import sh.liaison.core.projects.ProjectsClient
import sh.liaison.core.projects.ProjectsJson
import sh.liaison.core.projects.ReconcileCard
import sh.liaison.core.projects.TaskChecklist
import sh.liaison.core.projects.TaskDetail
import sh.liaison.core.projects.TaskSnapshot
import sh.liaison.core.projects.Timesheet
import sh.liaison.core.server.ServerConnection
import sh.liaison.mobile.FakeLiaison
import sh.liaison.mobile.SERVER

/** Server-shaped projects answers (the contract's fields, as the api tests return them). */
object Px {
    const val ME = "u1"

    fun task(id: String, status: String, position: Double, title: String = "Task $id", key: String? = "ATL-$id", parent: String? = null, due: String? = null, release: String? = null) =
        """{"id":"$id","orgId":"o1","projectId":"p1","statusId":"$status","title":"$title","key":${key?.let { "\"$it\"" } ?: "null"},"position":$position,
            "parentTaskId":${parent?.let { "\"$it\"" } ?: "null"},"blocked":false,"childCount":0,"dueDate":${due?.let { "\"$it\"" } ?: "null"},
            "release":${release?.let { "\"$it\"" } ?: "null"},"createdAt":"2026-11-01T10:00:00Z","createdBy":"u1","depth":0,"fields":{},"labels":[],
            "priority":"normal","threadId":"th-$id","updatedAt":"2026-11-02T10:00:00Z"}"""

    fun project(kind: String? = null, archived: Boolean = false) =
        """{"id":"p1","orgId":"o1","name":"Atlas redesign","key":"ATL","keyLocked":true,"checklistOnCards":true,"createdAt":"2026-10-01T00:00:00Z",
            "updatedAt":"2026-11-01T00:00:00Z","fields":[{"key":"budget","label":"Budget","type":"number"}],"ownerId":"u1","owner":{"id":"u1","name":"Ada Lovelace"},
            "taskCount":4,"timeBudgets":true,"validationLevels":[{"id":"l1","name":"Dev"},{"id":"l2","name":"QA"}],
            ${kind?.let { "\"kind\":\"$it\"," } ?: ""}"archivedAt":${if (archived) "\"2026-11-20T00:00:00Z\"" else "null"},
            "description":"The new storefront, shipped before the winter sale.",
            "statuses":[{"id":"todo","label":"To do","order":1,"projectId":"p1","terminal":false},
                        {"id":"doing","label":"In progress","order":2,"projectId":"p1","terminal":false},
                        {"id":"done","label":"Done","order":3,"projectId":"p1","terminal":true}]}"""

    val TASKS = listOf(
        task("1", "todo", 1.0, "Write the checkout copy", due = "2026-12-04", release = "2.1"),
        task("2", "todo", 2.0, "Pick the photo set"),
        task("3", "doing", 1.0, "Build the cart drawer"),
        task("4", "done", 1.0, "Agree the colours"),
        task("5", "todo", 1.0, "Draft the French copy", parent = "1"),
    )

    val PROJECT: Project get() = ContractJson.decodeFromString(project())
    val TASK_ROWS: List<ProjectTask> get() = TASKS.map { ContractJson.decodeFromString(ProjectTask.serializer(), it) }
    val BOARD get() = BoardSnapshot(PROJECT, TASK_ROWS)

    val ROWS: List<ProjectRow> = listOf(
        """{"id":"p1","orgId":"o1","name":"Atlas redesign","key":"ATL","createdAt":"x","updatedAt":"2026-11-27T10:00:00Z","ownerId":"u1","owner":{"id":"u1","name":"Ada Lovelace"},"taskCount":12}""",
        """{"id":"p2","orgId":"o1","name":"Sales pipeline","key":"DEAL","createdAt":"x","updatedAt":"2026-11-25T10:00:00Z","ownerId":"u2","owner":{"id":"u2","name":"Claire Martin"},"taskCount":7}""",
    ).map { ContractJson.decodeFromString(ProjectRow.serializer(), it) }

    val INVOLVED: List<InvolvedTask> = listOf(
        """{"id":"1","key":"ATL-1","title":"Write the checkout copy","projectId":"p1","projectName":"Atlas redesign","statusId":"todo","statusLabel":"To do","statusTerminal":false,
            "priority":"normal","threadId":"th-1","updatedAt":"2026-11-28T10:00:00Z","timeboxMinutes":180,"dueDate":"2026-12-04","involvementKinds":["commented"],
            "involvement":{"kind":"commented","at":"2026-11-28T10:00:00Z","viaAgent":false,"fields":[],"summary":"x"}}""",
        """{"id":"3","key":"ATL-3","title":"Build the cart drawer","projectId":"p1","projectName":"Atlas redesign","statusId":"doing","statusLabel":"In progress","statusTerminal":false,
            "priority":"high","threadId":"th-3","updatedAt":"2026-11-27T10:00:00Z","involvementKinds":["status_changed"],
            "involvement":{"kind":"status_changed","at":"2026-11-27T10:00:00Z","viaAgent":true,"statusLabel":"In progress","fields":[],"summary":"x"}}""",
    ).map { ContractJson.decodeFromString(InvolvedTask.serializer(), it) }

    val DETAIL: TaskDetail = ContractJson.decodeFromString(
        """{"id":"1","orgId":"o1","projectId":"p1","statusId":"todo","title":"Write the checkout copy","key":"ATL-1","position":1,"blocked":false,"childCount":1,
            "createdAt":"2026-11-01T10:00:00Z","createdBy":"u1","createdByName":"Ada Lovelace","depth":0,"fields":{"budget":1200},"labels":[],"priority":"high",
            "threadId":"th-1","updatedAt":"2026-11-02T10:00:00Z","dueDate":"2026-12-04","release":"2.1","assigneeId":"u2","assignee":{"id":"u2","name":"Claire Martin"},
            "description":"Short, friendly, and in both languages.","checklist":{"blocking":[],"complete":1,"failing":1,"perLevel":[],"total":3},
            "transitions":[{"id":"tr1","actorType":"user","actorName":"Ada Lovelace","at":"2026-11-01T10:00:00Z","toStatusId":"todo","toStatusLabel":"To do"},
                           {"id":"tr2","actorType":"agent","actorName":"Ada's agent","at":"2026-11-03T10:00:00Z","fromStatusId":"doing","fromStatusLabel":"In progress","toStatusId":"todo","toStatusLabel":"To do"}]}""",
    )

    val CHECKLIST: TaskChecklist = ContractJson.decodeFromString(
        """{"levels":[{"id":"l1","name":"Dev"},{"id":"l2","name":"QA"}],"status":{"blocking":[],"complete":1,"failing":1,"perLevel":[],"total":3},
            "items":[{"id":"i1","taskId":"1","title":"Headline","position":1,"checked":true,"createdAt":"x","createdBy":"u1","updatedAt":"x",
                      "validations":{"l1":{"at":"2026-11-03T09:00:00Z","by":"u1","state":"success","via":"human"},"l2":{"at":"2026-11-03T09:00:00Z","by":"u2","state":"success","via":"agent"}}},
                     {"id":"i2","taskId":"1","title":"Button labels","position":2,"checked":false,"createdAt":"x","createdBy":"u1","updatedAt":"x",
                      "validations":{"l2":{"at":"2026-11-04T09:00:00Z","by":"u2","state":"fail","via":"human"}}},
                     {"id":"i3","taskId":"1","title":"Legal footer","position":3,"checked":false,"createdAt":"x","createdBy":"u1","updatedAt":"x","validations":{}}]}""",
    )

    val TASK_SNAPSHOT get() = TaskSnapshot(DETAIL, PROJECT, CHECKLIST)

    val DEALS: DealBoard = ContractJson.decodeFromString(
        """{"projectId":"p2","closedMonth":"2026-11","timeZone":"UTC","columns":[
            {"statusId":"lead","label":"Lead","count":2,"sums":[{"currency":"EUR","sum_minor":1740000}],
             "deals":[{"taskId":"d1","key":"DEAL-1","title":"Northwind order","companyName":"Northwind","quietDays":6,"nextStep":"Send the quote","amount":{"amountMinor":1240000,"currency":"EUR","amountPeriod":"once"}},
                      {"taskId":"d2","key":"DEAL-2","title":"Studio retainer","quietDays":0,"amount":{"amountMinor":500000,"currency":"EUR","amountPeriod":"month"}}]},
            {"statusId":"won","label":"Won","count":1,"dealOutcome":"won","sums":[],"deals":[{"taskId":"d3","key":"DEAL-3","title":"Fabrikam","closedAt":"2026-11-20"}]},
            {"statusId":"lost","label":"Lost","count":0,"dealOutcome":"lost","sums":[],"deals":[]}]}""",
    )

    val CAPACITY: Capacity = ProjectsJson.decodeFromString(
        """{"week":"2026-W48","from":"2026-11-23","to":"2026-11-29","availableMinutes":4800,"plannedMinutes":3300,"covers":"Planned time from timeboxes on 2 projects.",
            "people":[{"userId":"u1","name":"Ada Lovelace","availableMinutes":2400,"plannedMinutes":1800,"tasks":[{"id":"1","key":"ATL-1","title":"Write the checkout copy","minutes":180}]},
                      {"userId":"u2","name":"Claire Martin","availableMinutes":2400,"plannedMinutes":1500,"note":"2 days off","tasks":[]}],
            "left":[{"id":"9","key":"ATL-9","title":"Old migration","minutes":120}]}""",
    )

    val CANDIDATES: Capacity = CAPACITY.copy(candidates = listOf(sh.liaison.core.projects.CapacityCandidate("u2", "Claire Martin", 900, true)), taskId = "1")

    val SHEET: Timesheet = ProjectsJson.decodeFromString(
        """{"projectId":"p1","projectName":"Atlas redesign","month":"2026-11","period":{"from":"2026-11-01","to":"2026-11-30","label":"November 2026"},
            "lines":[{"entryId":"e1","date":"2026-11-03","person":"Ada Lovelace","taskId":"1","taskKey":"ATL-1","task":"Write the checkout copy","minutes":90,"hours":"1h 30m"},
                     {"entryId":"e2","date":"2026-11-04","person":"Claire Martin","taskId":"3","taskKey":"ATL-3","task":"Build the cart drawer","minutes":240,"hours":"4h"}],
            "totalMinutes":330,"total":"5h 30m","partial":true,"coverageLine":"Covers 3 of the month's 4 weeks.","note":"n","message":"m"}""",
    )

    val CARD: ReconcileCard = ProjectsJson.decodeFromString(
        """{"title":"Atlas redesign, November 2026: planned vs done","fit":"over","sub":"Planned 10h. Billed 12h, more than planned. Time spent 12h.",
            "cover":"Time spent is entered on 3 of 4 tasks.","groups":[{"label":"In the plan","rows":[{"id":"r1","name":"Checkout copy","planned":"4h","real":"5h","bill":"5h","amount":{"minor":50000,"currency":"EUR"}}]},
            {"label":"Not in the plan","rows":[{"id":"r2","name":"Hotfix","why":"Asked by the client on 12 November","real":"2h","bill":"0h"}]}],
            "notes":[{"text":"1 line not in the plan is left off the bill."}]}""",
    )

    val ALL = ProjectPermissions(projectsRead = true, projectsWrite = true, tasksRead = true, tasksWrite = true, capacityRead = true, datedSheetRead = true, reconcileRead = true, dealsRead = true, dealsWrite = true)
}

/** A signed-in client on a fake server, and a scope to run models on; [scopes] go into the access token. */
class ProjectsWorld(scopes: List<String> = emptyList()) {
    val server = FakeLiaison()
    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    val scope = CoroutineScope(SupervisorJob() + thread)
    val connection = ServerConnection(SERVER, ClientInfo(ClientPlatform.ANDROID, "2.0.0"), InMemorySecureStore(), NoopLogger, server.engine, cacheDispatcher = Dispatchers.Unconfined)
    val deps = ProjectsDeps(ProjectsClient(connection.api), cacheOf = { null })
    var offline = false
    val notices = java.util.Collections.synchronizedList(mutableListOf<ProjectNotice>())

    init {
        runBlocking { connection.auth.saveSession(if (scopes.isEmpty()) "A0" else jwt(scopes), "R0") }
    }

    fun close() = scope.cancel()
}

/** An unsigned access token carrying [scopes] (the apps read scopes from it to show what is allowed). */
@OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
private fun jwt(scopes: List<String>): String {
    val b64 = kotlin.io.encoding.Base64.UrlSafe.withPadding(kotlin.io.encoding.Base64.PaddingOption.ABSENT)
    val payload = """{"sub":"u1","scopes":[${scopes.joinToString(",") { "\"$it\"" }}]}"""
    return "${b64.encode("{}".encodeToByteArray())}.${b64.encode(payload.encodeToByteArray())}.sig"
}
