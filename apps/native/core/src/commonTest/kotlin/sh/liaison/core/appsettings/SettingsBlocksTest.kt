// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.contract.ContractJson

class SettingsBlocksTest {
    private fun page(app: String, json: String) = SettingsPage.parse(app, ContractJson.parseToJsonElement(json))

    @Test
    fun everyInTreeSectionParsesWithNoUnsupportedBlockButTheWebOnlyCustomOnes() {
        val all = listOf(
            page("tickets", SettingsFixtures.tickets),
            page("mail", SettingsFixtures.mail),
            page("calendar", SettingsFixtures.calendar),
            page("projects", SettingsFixtures.projects),
        )
        assertEquals(14, all.sumOf { it.sections.size }, "the 14 P4 sections")
        val unsupported = all.flatMap { p -> p.sections.flatMap { s -> s.blocks.filterIsInstance<SettingsBlock.Unsupported>().map { "${p.app}:${s.id}:${it.what}" } } }
        assertEquals(emptyList(), unsupported)
        // The Google client's read lines and Remove are drawn natively; setting it opens the web.
        val google = all.first { it.app == "mail" }.sections.first { it.id == "google-client" }
        assertEquals(listOf(NativeCustomBlock.GOOGLE_CLIENT), google.blocks.filterIsInstance<SettingsBlock.Custom>().map { it.kind })
        // The mailboxes are drawn natively (the apps' mail accounts page).
        val mailAccounts = all.first { it.app == "mail" }.sections.first { it.id == "accounts" }
        assertEquals(listOf(NativeCustomBlock.MAIL_ACCOUNTS), mailAccounts.blocks.filterIsInstance<SettingsBlock.Custom>().map { it.kind })
        // The calendars to sync are drawn natively (the apps' Calendars screen).
        val calendarAccounts = all.first { it.app == "calendar" }.sections.first { it.id == "accounts" }
        assertEquals(listOf(NativeCustomBlock.CALENDAR_CHOICES), calendarAccounts.blocks.filterIsInstance<SettingsBlock.Custom>().map { it.kind })
    }

    @Test
    fun ticketsBlocksOfEveryKind() {
        val p = page("tickets", SettingsFixtures.tickets)
        assertEquals(listOf("signature", "inboxes", "categories", "response-times", "id-segments", "api-keys"), p.sections.map { it.id })
        val signature = p.section("signature")!!
        assertEquals(SettingsScope.USER, signature.scope)
        assertNull(signature.adminScope)
        val sigField = assertIs<SettingsBlock.Field>(signature.blocks.single()).field
        assertEquals(SettingsFieldType.TEXTAREA, sigField.type)
        assertEquals("tickets.settingsPage.signature.title", signature.title.key)

        val inboxes = p.section("inboxes")!!
        assertEquals("tickets:inboxes:admin", inboxes.adminScope)
        assertEquals(listOf("gmail", "imap"), assertIs<SettingsBlock.Connections>(inboxes.blocks[0]).names)
        assertEquals(NativeCustomBlock.TICKETS_INBOX_ROUTING, assertIs<SettingsBlock.Custom>(inboxes.blocks[1]).kind)

        val tree = assertIs<SettingsBlock.Tree>(p.section("categories")!!.blocks.single())
        assertEquals("categories.reorder", tree.ops.reorder)

        val rt = p.section("response-times")!!
        val types = rt.fields.map { it.type }
        assertTrue(SettingsFieldType.DURATION in types && SettingsFieldType.SCHEDULE in types && SettingsFieldType.DATES in types && SettingsFieldType.SELECT in types)
        val toggle = rt.fields.first { it.key == "enabled" }
        assertEquals(FieldSource.Tool("approveFromHome.get", "approveFromHome.set"), toggle.source)
        assertNull(rt.unitSetTool, "one tool-backed field among settings fields: saved on change")
        assertEquals(JsonPrimitive(3600), rt.fields.first { it.key == "sla.targets.urgent" }.default)

        assertEquals(NativeCustomBlock.TICKETS_ID_SEGMENTS, assertIs<SettingsBlock.Custom>(p.section("id-segments")!!.blocks.single()).kind)

        val keys = assertIs<SettingsBlock.ListBlock>(p.section("api-keys")!!.blocks.single())
        assertEquals("key", keys.revealOnCreate)
        assertEquals("apiKeys.revoke", keys.ops.archive)
        assertEquals("tickets.settingsPage.apiKeys.revoke", keys.archiveLabel?.key)
        assertEquals(ListColumnFormat.DATETIME, keys.columns.first { it.key == "last_used_at" }.format)
        assertTrue(keys.createFields.first { it.key == "label" }.validation!!.required)
    }

    @Test
    fun aSectionOfTwoFieldsOnOneSetterIsSavedAsAUnit() {
        val time = page("projects", SettingsFixtures.projects).section("time")!!
        assertEquals("time_settings_set", time.unitSetTool)
        assertEquals("time_settings_get", time.fields.first { it.key == "daysOffCalendarId" }.optionsTool)
    }

    @Test
    fun unknownBlocksAndFieldTypesAreNeverGuessed() {
        val p = page(
            "x",
            """{"sections":[{"id":"a","title":"A","scope":"user","blocks":[
              {"block":"wizard","fallback":{"text":"Set this up on the web.","href":"/settings/apps/x"}},
              {"block":"field","key":"c","type":"color","label":"Colour"},
              {"block":"custom","component":"Mystery","reason":"r","fallback":{"text":"t","href":"//evil.example"}},
              {"block":"list","ops":{},"columns":[]},
              {"block":"field","key":"ok","type":"toggle","label":"On"}
            ]}]}""",
        )
        val blocks = p.sections.single().blocks
        val wizard = assertIs<SettingsBlock.Unsupported>(blocks[0])
        assertEquals("block:wizard", wizard.what)
        assertEquals(SettingsFallback("Set this up on the web.", "/settings/apps/x"), wizard.fallback)
        assertEquals("field:color", assertIs<SettingsBlock.Unsupported>(blocks[1]).what)
        val mystery = assertIs<SettingsBlock.Unsupported>(blocks[2])
        assertNull(mystery.fallback?.href, "a fallback link never names another host")
        assertIs<SettingsBlock.Unsupported>(blocks[3])
        assertIs<SettingsBlock.Field>(blocks[4])
    }

    @Test
    fun malformedSectionsAreDroppedAndOrgSectionsGetTheDefaultAdminScope() {
        val p = page(
            "x",
            """{"sections":[
              {"id":"Bad Id","title":"A","scope":"user","blocks":[{"block":"field","key":"a","type":"text","label":"A"}]},
              {"id":"b","title":"B","scope":"team","blocks":[{"block":"field","key":"a","type":"text","label":"A"}]},
              {"id":"c","title":"C","scope":"org","blocks":[{"block":"field","key":"a","type":"text","label":"A"}]},
              {"id":"d","title":"D","scope":"user","blocks":[]}
            ]}""",
        )
        assertEquals(listOf("c"), p.sections.map { it.id })
        assertEquals("kernel:apps:admin", p.sections.single().adminScope)
    }

    @Test
    fun durationsReadInTheLargestUnitAndSaveInSeconds() {
        assertEquals(DurationUnit.HOURS, DurationValue.unitOf(JsonPrimitive(7200)))
        assertEquals(DurationUnit.DAYS, DurationValue.unitOf(JsonPrimitive(86400)))
        assertEquals(DurationUnit.MINUTES, DurationValue.unitOf(JsonPrimitive(90)))
        assertEquals(DurationUnit.MINUTES, DurationValue.unitOf(JsonNull))
        assertEquals("2", DurationValue.count(JsonPrimitive(7200), DurationUnit.HOURS))
        assertEquals("1.5", DurationValue.count(JsonPrimitive(5400), DurationUnit.HOURS))
        assertEquals(JsonPrimitive(5400L), DurationValue.toValue("1,5", DurationUnit.HOURS))
        assertEquals(JsonNull, DurationValue.toValue(" ", DurationUnit.HOURS))
        assertEquals(JsonPrimitive("abc"), DurationValue.toValue("abc", DurationUnit.HOURS), "not a number: sent as typed, the server says why")
    }

    @Test
    fun scheduleKeepsOnlyWellFormedWindowsAndOpensWithNineToSix() {
        val s = WeeklySchedule.of(ContractJson.parseToJsonElement("""{"mon":[["08:00","17:00"],[1,2]],"tue":"x"}"""))
        assertEquals(listOf(TimeWindow("08:00", "17:00")), s.windows(WeekDay.MON))
        assertTrue(!s.isOpen(WeekDay.TUE))
        val opened = s.withOpen(WeekDay.TUE, true)
        assertEquals(WeeklySchedule.DEFAULT_WINDOW, opened.windows(WeekDay.TUE).single())
        val json = opened.withWindow(WeekDay.MON, TimeWindow("07:30", "16:00")).toJson().jsonObject
        assertEquals("07:30", json["mon"]!!.jsonArray[0].jsonArray[0].jsonPrimitive.content)
        assertEquals(7, json.size)
        val bad = WeeklySchedule.of(JsonObject(emptyMap())).withWindow(WeekDay.SUN, TimeWindow("25:00", "18:00"))
        val field = SettingsField("s", SettingsFieldType.SCHEDULE, SettingsText("S", null), null, emptyList(), null, null, null, FieldSource.Settings)
        assertEquals(FieldProblem.BAD_TIME, SettingsValues.problem(field, bad.toJson()))
    }

    @Test
    fun namedDatesSortAndNeedADateAndAName() {
        val list = DatesValue.of(ContractJson.parseToJsonElement("""[{"date":"2026-12-25","label":"Christmas"},{"label":"no date"}]"""))
        assertEquals(1, list.size)
        val added = DatesValue.adding(list, "2026-01-01", " New year ")!!
        assertEquals(listOf("2026-01-01", "2026-12-25"), added.map { it.date })
        assertEquals("New year", added.first().label)
        assertNull(DatesValue.adding(list, "2026-1-1", "x"))
        assertNull(DatesValue.adding(list, "2026-01-01", " "))
    }

    @Test
    fun optionsAndRowsOfEveryAnswerShape() {
        fun j(s: String) = ContractJson.parseToJsonElement(s)
        assertEquals(listOf("a", "b"), SettingsValues.optionsOf(j("""["a","b"]""")).map { it.label })
        assertEquals(listOf("c1" to "Team", "c2" to "c2"), SettingsValues.optionsOf(j("""{"options":[{"id":"c1","name":"Team"},{"value":"c2"},{"label":"no value"}]}""")).map { it.valueText to it.label })
        assertEquals(2, SettingsValues.rowsOf(j("""{"rows":[{"id":"1"},{"id":"2"}]}""")).size)
        assertEquals(1, SettingsValues.rowsOf(j("""{"nodes":[{"id":"1"}],"version":"v"}""")).size)
        assertEquals(1, SettingsValues.rowsOf(j("""[{"id":"1"},"x"]""")).size)
        assertEquals(0, SettingsValues.rowsOf(j("""{"error":{"code":"x"}}""")).size)
    }

    @Test
    fun validationMirrorsTheManifest() {
        val time = page("projects", SettingsFixtures.projects).section("time")!!
        val hours = time.fields.first { it.key == "hoursPerDay" }
        assertEquals(FieldProblem.TOO_LARGE, SettingsValues.problem(hours, JsonPrimitive(25)))
        assertEquals(FieldProblem.TOO_SMALL, SettingsValues.problem(hours, JsonPrimitive(0)))
        assertEquals(FieldProblem.NOT_A_NUMBER, SettingsValues.problem(hours, JsonPrimitive("eight")))
        assertNull(SettingsValues.problem(hours, JsonPrimitive(8)))
        assertEquals(JsonPrimitive(8L), SettingsValues.numberValue("8"))
        assertEquals(JsonPrimitive(7.5), SettingsValues.numberValue("7,5"))
        val label = assertIs<SettingsBlock.ListBlock>(page("tickets", SettingsFixtures.tickets).section("api-keys")!!.blocks.single()).createFields.first()
        assertEquals(FieldProblem.REQUIRED, SettingsValues.problem(label, JsonPrimitive("  ")))
    }

    @Test
    fun listCellsByFormat() {
        val row = ContractJson.parseToJsonElement(
            """{"label":"Web","allowed_origins":["https://a.example","https://b.example"],"last_used_at":"2026-11-30T10:00:00Z","state":"failed","err":"Token expired","rate":2000,"kind":"x"}""",
        ).jsonObject
        fun col(key: String, format: ListColumnFormat, errorKey: String? = null) =
            ListColumn(key, SettingsText(key, null), format, listOf(SettingsOption(JsonPrimitive("failed"), SettingsText("Failed", null))), errorKey)
        assertEquals(ListCell.Text("https://a.example, https://b.example"), ListCells.cell(col("allowed_origins", ListColumnFormat.TEXT), row))
        assertEquals(ListCell.Time(1796032800000), ListCells.cell(col("last_used_at", ListColumnFormat.DATETIME), row))
        assertEquals(ListCell.Time(null), ListCells.cell(col("never", ListColumnFormat.DATETIME), row))
        assertEquals(ListCell.Status("Failed", "failed", "Token expired"), ListCells.cell(col("state", ListColumnFormat.STATUS, "err"), row))
        assertEquals(ListCell.Text("x"), ListCells.cell(col("kind", ListColumnFormat.ENUM), row), "a value without an option reads as itself")
        assertEquals(ListCell.Percent(0.2), ListCells.cell(col("rate", ListColumnFormat.BASIS_POINTS), row))
    }

    @Test
    fun fieldValueFallsBackToItsDefault() {
        val urgent = page("tickets", SettingsFixtures.tickets).section("response-times")!!.fields.first()
        assertEquals(JsonPrimitive(3600), urgent.valueOrDefault(null))
        assertEquals(JsonPrimitive(3600), urgent.valueOrDefault(JsonNull))
        assertEquals(JsonPrimitive(60), urgent.valueOrDefault(JsonPrimitive(60)))
        assertNotNull(urgent.label.key)
    }
}
