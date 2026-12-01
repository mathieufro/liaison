// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.contract.ContractJson

class SettingsEditorsTest {
    // categories.tree answers the admin rows (snake_case) and the tree's version.
    private val categories = ContractJson.parseToJsonElement(
        """{"version":"v7","nodes":[
          {"id":"c1","parent_id":null,"name":"Billing","sort_order":0},
          {"id":"c2","parent_id":"c1","name":"Refunds","sort_order":0},
          {"id":"c3","parent_id":null,"name":"Hardware","sort_order":1},
          {"id":"c4","parent_id":null,"name":"Old","sort_order":2,"archived_at":"2026-01-01T00:00:00Z"},
          {"id":"c5","parent_id":"gone","name":"Orphan","sort_order":0}
        ]}""",
    )

    @Test
    fun aTreeLoadsWithoutArchivedRowsOrOrphans() {
        val t = TreeEditor.load(categories, 2)
        assertEquals(listOf("Billing" to 1, "Refunds" to 2, "Hardware" to 1), t.rows.map { it.node.name to it.depth })
        assertFalse(t.isDirty)
    }

    @Test
    fun stagedEditsAreSentAsOneReorderOnTheLoadedVersion() {
        var t = TreeEditor.load(categories, 2)
        t = t.add("c3", "Keyboards")!!
        t = t.rename("c1", "Billing & plans")!!
        t = t.shift("c3", -1)!!
        t = t.archive("c2")!!
        assertEquals(4, t.changeCount, "new + renamed + two moved by the shift ... + one archived, as the web counts")
        val p = t.reorderParams()
        assertEquals("v7", p["baseVersion"]!!.jsonPrimitive.content)
        val nodes = p["nodes"]!!.jsonArray.map { it.jsonObject }
        val hardware = nodes.first { it["id"]?.jsonPrimitive?.content == "c3" }
        assertEquals(0, hardware["sortOrder"]!!.jsonPrimitive.int)
        assertEquals(JsonNull, hardware["parentId"])
        val kb = nodes.first { it["name"]?.jsonPrimitive?.content == "Keyboards" }
        assertEquals("new-1", kb["tempId"]!!.jsonPrimitive.content)
        assertEquals("c3", kb["parentId"]!!.jsonPrimitive.content)
        val archived = nodes.first { it["id"]?.jsonPrimitive?.content == "c2" }
        assertTrue(archived["archived"]!!.jsonPrimitive.boolean)
        assertEquals("c1", archived["parentId"]!!.jsonPrimitive.content, "archived at its saved place")
    }

    @Test
    fun aTreeNeverGoesDeeperThanItsMaxDepth() {
        val t = TreeEditor.load(categories, 2)
        assertNull(t.add("c2", "Too deep"), "Refunds is at depth 2 of 2")
        // Billing has a child: it may not go under Hardware (depth 3), only stay at top level.
        assertTrue(t.moveTargets("c1").none { it.parentKey == "c3" })
        assertNull(t.moveTo("c1", "c3"))
        val moved = t.moveTo("c3", "c1")!!
        assertEquals(listOf("Billing", "Refunds", "Hardware"), moved.rows.map { it.node.name })
        assertEquals(2, moved.rows.first { it.node.key == "c3" }.depth)
        assertTrue(moved.moveTargets("c3").any { it.parentKey == null }, "back to the top level")
        assertNull(t.shift("c1", -1), "first already")
    }

    @Test
    fun idSegmentsValidateTheCodesAndPreviewTheFirstOne() {
        val stored = IdSegmentDraft.of(ContractJson.parseToJsonElement("""{"idSegment":{"by":"audience","codes":{"b2b":"B2B"}}}"""))
        assertEquals(IdSegmentBy.AUDIENCE, stored.by)
        assertEquals("ticket-B2B-123", stored.preview(IdSegmentDraft.AUDIENCE_VALUES))
        val typed = stored.withCode("b2c", " cx ")
        assertEquals("CX", typed.codes["b2c"])
        assertNull(typed.problem)
        assertEquals(IdSegmentProblem.DUPLICATE_CODE, typed.withCode("b2c", "b2b").problem)
        assertEquals(IdSegmentProblem.BAD_CODE, typed.withCode("b2c", "TOO-LONG-1").problem)
        val cleared = typed.withBy(IdSegmentBy.TEAM)
        assertTrue(cleared.codes.isEmpty(), "another field's keys mean nothing")
        assertEquals("ticket-123", cleared.preview(emptyList()))
        val none = IdSegmentDraft(IdSegmentBy.NONE, mapOf("x" to "X")).params()
        assertEquals(JsonObject(emptyMap()), none["codes"])
        assertEquals(IdSegmentBy.NONE, IdSegmentDraft.of(JsonObject(emptyMap())).by)
        assertEquals(
            listOf("Sales"),
            IdSegmentDraft.teamValues(ContractJson.parseToJsonElement("""[{"team":"Sales","openCount":2},{"team":""}]""")).map { it.label },
        )
    }

    @Test
    fun inboxesReadSnakeCaseRowsAndSaveAsTheWebDoes() {
        val rows = ContractJson.parseToJsonElement(
            """[
              {"id":"i1","name":"Support","kind":"mailbox","email_address":"support@example.com","ack_enabled":null,
               "close_silent_enabled":true,"close_silent_nudge_days":3,
               "connection_health":{"status":"needs_reconnect","reason":"missing_scopes","connection":"gmail","missingScopes":["gmail.send"]}},
              {"id":"i2","name":"Bugs","kind":"api","replyViaInboxId":"i1"},
              {"id":"i3","name":"Gone","archived_at":"2026-01-01T00:00:00Z"}
            ]""",
        )
        val list = InboxSettings.list(rows)
        assertEquals(listOf("i1", "i2"), list.map { it.id })
        val support = list[0]
        assertTrue(support.ackEnabled, "acknowledgement is on unless turned off")
        assertEquals(3, support.closeSilentNudgeDays)
        assertEquals(InboxSettings.DEFAULT_CLOSE_DAYS, support.closeSilentCloseDays)
        assertEquals(InboxHealthReason.MISSING_SCOPES, support.health!!.reason)
        assertTrue(support.health!!.needsReconnect)
        val params = support.copy(defaultTeam = "  ", slaPromisePhrase = " ", closeSilentNudgeDays = 400).updateParams()
        assertEquals(JsonNull, params["defaultTeam"])
        assertEquals(InboxSettings.DEFAULT_SLA_PROMISE, params["slaPromisePhrase"]!!.jsonPrimitive.content)
        assertEquals(90, params["closeSilentNudgeDays"]!!.jsonPrimitive.int)
        assertNull(params["replyViaInboxId"], "a mailbox inbox never sends the API inbox's reply route")
        assertEquals("i1", list[1].updateParams()["replyViaInboxId"]!!.jsonPrimitive.content)
        assertEquals(7, InboxSettings.parseDays("x", 7))
        assertEquals(1, InboxSettings.parseDays("0", 7))
        assertEquals(
            "https://liaison.example/webhooks/o1/inboxes/i2/tickets/create",
            InboxSettings.ingestUrl("https://liaison.example/", "o1", "i2"),
        )
        val api = InboxSettings.apiInboxParams(" Bugs ", null, "", "QA", restricted = true)
        assertEquals("api", api["kind"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, api["replyFromEmail"])
        assertEquals(JsonPrimitive("restricted"), api["defaultSensitivity"])
    }
}
