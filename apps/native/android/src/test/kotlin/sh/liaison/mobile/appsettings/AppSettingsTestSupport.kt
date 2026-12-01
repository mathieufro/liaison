// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.appsettings.AppSettingsState
import sh.liaison.core.appsettings.FieldState
import sh.liaison.core.appsettings.FieldStatus
import sh.liaison.core.appsettings.SettingsPage
import sh.liaison.core.appsettings.SettingsReadError
import sh.liaison.core.appsettings.ToolOutcome
import sh.liaison.core.appsettings.UnitDraft

/** A backend answering each tool from [answers]; records every call (tool, params, write). */
class FakeBackend(override val app: String, private val answers: Map<String, String> = emptyMap()) : SettingsBackend {
    val calls = mutableListOf<Triple<String, JsonObject, Boolean>>()
    var failWith: ToolOutcome.Failed? = null
    override val orgId: String = "o1"

    override suspend fun run(tool: String, params: JsonObject, write: Boolean): ToolOutcome {
        calls += Triple(tool, params, write)
        failWith?.let { return it }
        val body = answers[tool] ?: return ToolOutcome.Ok(JsonObject(emptyMap()))
        if (body.startsWith("blocked")) return ToolOutcome.Pending("ap1")
        return ToolOutcome.Ok(Json.parseToJsonElement(body))
    }

    override fun hasTool(tool: String): Boolean = true

    override fun webUrl(path: String): String = "https://liaison.example.com$path"
}

/** Realistic tool answers (the tickets and projects handlers' shapes). */
object ToolAnswers {
    val tickets = mapOf(
        "categories.tree" to """{"version":"v3","nodes":[
            {"id":"c1","parent_id":null,"name":"Billing","sort_order":0},
            {"id":"c2","parent_id":"c1","name":"Refunds","sort_order":0},
            {"id":"c3","parent_id":null,"name":"Hardware","sort_order":1}]}""",
        "apiKeys.list" to """[{"id":"k1","label":"Website form","key_prefix":"lsk_7f3a","allowed_origins":["https://shop.example.com"],"last_used_at":null}]""",
        "apiKeys.create" to """{"id":"k2","key":"sample-key-shown-once"}""",
        "idSegment.get" to """{"idSegment":{"by":"audience","codes":{"b2b":"B2B"}}}""",
        "inboxes.list" to """[
            {"id":"i1","name":"Support","kind":"mailbox","email_address":"support@example.com","is_default_for_create":true,
             "connection_health":{"status":"needs_reconnect","reason":"expired_no_refresh","connection":"gmail"}},
            {"id":"i2","name":"Bug reports","kind":"api","reply_via_inbox_id":"i1"}]""",
    )
    val projects = mapOf(
        "labels.tree" to """{"version":"1","nodes":[{"id":"l1","name":"Design","sort_order":0},{"id":"l2","name":"Backend","sort_order":1}]}""",
        "time_settings_get" to """{"hoursPerDay":8,"daysOffCalendarId":null,"options":[{"value":"cal1","label":"Company holidays"}]}""",
        "days_off_list" to """[{"id":"d1","from":"2026-12-24","to":"2026-12-26","label":"Christmas"}]""",
    )
}

object SettingsStates {
    fun page(app: String, json: String): SettingsPage = SettingsPage.parse(app, Json.parseToJsonElement(json))

    fun loaded(app: String, json: String, values: Map<String, JsonElement> = emptyMap()): AppSettingsState =
        AppSettingsState.INITIAL.copy(loading = false, page = page(app, json), values = values)

    val ticketsAdmin: AppSettingsState = loaded(
        "tickets",
        SectionsFixtures.tickets,
        mapOf(
            "user:signature.text" to JsonPrimitive("Thanks,\nAda"),
            "org:sla.targets.urgent" to JsonPrimitive(1800),
            "org:sla.businessHours.timezone" to JsonPrimitive("Europe/Paris"),
            "org:sla.businessHours.weekly" to Json.parseToJsonElement("""{"mon":[["09:00","18:00"]],"tue":[["09:00","18:00"]],"wed":[],"thu":[["09:00","17:00"]],"fri":[["09:00","16:00"]],"sat":[],"sun":[]}"""),
            "org:sla.businessHours.holidays" to Json.parseToJsonElement("""[{"date":"2026-12-25","label":"Christmas"}]"""),
            "org:emailTemplate.headerName" to JsonPrimitive("Acme support"),
            "org:enabled" to JsonPrimitive(true),
        ),
    ).let { s ->
        // One field of each state the charter names: saved, waiting for approval, not saved.
        s.copy(
            fields = mapOf(
                "user:signature.text" to FieldState(FieldStatus.SAVED, null, null),
                "org:sla.targets.high" to FieldState(FieldStatus.FAILED, JsonPrimitive(5400), "The target must be at most a week."),
                "org:emailTemplate.accentColor" to FieldState(FieldStatus.PENDING, JsonPrimitive("#1F6FEB"), null),
            ),
            readErrors = mapOf("org:enabled" to SettingsReadError("pending", "waits")),
        )
    }

    val projectsAdmin: AppSettingsState = loaded("projects", SectionsFixtures.projects, mapOf("org:hoursPerDay" to JsonPrimitive(8))).let {
        it.copy(units = mapOf("time" to UnitDraft(mapOf("hoursPerDay" to JsonPrimitive(7)), FieldState.IDLE)))
    }

    val mailAdmin: AppSettingsState = loaded("mail", SectionsFixtures.mail, mapOf("org:gmail" to JsonPrimitive(true)))

    val calendarUser: AppSettingsState = loaded("calendar", SectionsFixtures.calendar, mapOf("user:awayFromCalendar" to JsonPrimitive(false)))
}
