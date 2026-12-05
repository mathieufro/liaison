// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json

/** The project settings a phone edits (web project settings, StatusManager, DeleteStatusDialog). */
class ProjectSettingsTest {
    private val statusesJson =
        """[{"id":"done","label":"Done","order":3,"projectId":"p1","terminal":true},
            {"id":"todo","label":"To do","order":1,"projectId":"p1","terminal":false},
            {"id":"doing","label":"Doing","order":2,"projectId":"p1","terminal":false}]"""
    private val projectJson =
        """{"data":{"id":"p1","orgId":"o1","name":"Atlas","key":"ATL","keyLocked":true,"checklistOnCards":false,"createdAt":"2026-10-01T00:00:00Z",
            "updatedAt":"2026-11-01T00:00:00Z","fields":[],"ownerId":"u1","owner":{"id":"u1","name":"Ann"},"taskCount":4,"validationLevels":[],
            "statuses":$statusesJson}}"""
    private val list = listOf(
        EditableStatus("todo", "To do", false, 1.0),
        EditableStatus("doing", "Doing", false, 2.0),
        EditableStatus("done", "Done", true, 3.0),
    )

    @Test
    fun movingAStatusUpOrDownStopsAtTheEnds() {
        assertEquals(listOf("doing", "todo", "done"), ProjectSettingsClient.reordered(list, "doing", -1))
        assertEquals(listOf("todo", "done", "doing"), ProjectSettingsClient.reordered(list, "doing", 1))
        assertNull(ProjectSettingsClient.reordered(list, "todo", -1))
        assertNull(ProjectSettingsClient.reordered(list, "done", 1))
        assertNull(ProjectSettingsClient.reordered(list, "gone", 1))
    }

    @Test
    fun editsUseTheProjectRoutesAndAnswerTheBoardOrder() = runTest {
        val server = FakeServer { s ->
            when {
                s.path.endsWith("/reorder") -> json("""{"data":$statusesJson}""")
                s.path.endsWith("/fields") -> json("""{"data":{"projectId":"p1","fields":[{"key":"due","label":"Due","type":"date","required":true}]}}""")
                s.data.method == HttpMethod.Post && s.path.endsWith("/statuses") -> json("""{"data":{"id":"new","label":"Review","order":4,"projectId":"p1","terminal":false}}""")
                s.data.method == HttpMethod.Patch && s.path.contains("/statuses/") -> json("""{"data":{"id":"doing","label":"In progress","order":2,"projectId":"p1","terminal":true}}""")
                else -> json(projectJson)
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val c = ProjectSettingsClient(api)
        assertEquals(listOf("todo", "doing", "done"), c.statuses("p1").map { it.id })
        c.add("p1", "  Review ")
        assertEquals("Review", server.seen.first { it.data.method == HttpMethod.Post }.json["label"]!!.jsonPrimitive.content)
        c.relabel("p1", "doing", "In progress")
        c.setTerminal("p1", "doing", true)
        val patches = server.seen.filter { it.data.method == HttpMethod.Patch }
        assertEquals("/api/projects/p1/statuses/doing", patches[0].path)
        assertEquals("true", patches[1].json["terminal"]!!.jsonPrimitive.content)
        c.move("p1", list.map { it.id }, "done", -1)
        assertEquals(listOf("todo", "done", "doing"), server.seen.last().json["orderedStatusIds"]!!.jsonArray.map { it.jsonPrimitive.content })
        // At an end nothing is sent.
        val before = server.seen.size
        assertNull(c.move("p1", list.map { it.id }, "todo", -1))
        assertEquals(before, server.seen.size)
        c.rename("p1", " Atlas 2 ", "")
        val renamed = server.seen.last()
        assertEquals("/api/projects/p1", renamed.path)
        assertEquals("Atlas 2", renamed.json["name"]!!.jsonPrimitive.content)
        assertEquals(FieldSummary("due", "Due", "date", true), c.fields("p1").single())
    }

    @Test
    fun aStatusStillInUseOffersTheOthersThenMovesItsTasksAndDeletes() = runTest {
        var deletes = 0
        val server = FakeServer { s ->
            when {
                s.data.method == HttpMethod.Delete && deletes++ == 0 -> error(HttpStatusCode.Conflict, "status_in_use")
                s.data.method == HttpMethod.Delete -> json("""{"data":{"deleted":true}}""")
                s.data.method == HttpMethod.Get -> json(projectJson)
                else -> json("""{"data":{"movedCount":3}}""")
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val c = ProjectSettingsClient(api)
        val answer = c.delete("p1", "doing")
        assertTrue(answer is StatusDelete.InUse)
        assertEquals(listOf("todo", "done"), answer.targets.map { it.id })
        c.moveTasksAndDelete("p1", "doing", "done")
        val migrate = server.seen.first { it.path.endsWith("/migrate") }
        assertEquals("done", migrate.json["targetStatusId"]!!.jsonPrimitive.content)
        assertEquals(HttpMethod.Delete, server.seen.last().data.method)
    }
}
