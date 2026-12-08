// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.noContent
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListOrgExportsDataItem
import sh.liaison.core.contract.Envelope
import sh.liaison.core.files.FileTransport
import sh.liaison.core.files.TransferAnswer
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.Router

/** The admin core: who sees which section, paging to the last person, keyed creates, guards' refusals, toggles, rows, links. */
class AdminCoreTest {
    // ---- sections ------------------------------------------------------------------------

    @Test
    fun aSectionIsAbsentWithoutItsScopeAndAParentScopeOpensIt() {
        assertEquals(listOf(AdminSection.USERS, AdminSection.ROLES), AdminSection.visible(listOf("kernel:users:admin")))
        assertEquals(emptyList(), AdminSection.visible(listOf("kernel:users:read", "tickets")))
        assertEquals(AdminSection.entries, AdminSection.visible(listOf("*")))
        assertEquals(listOf(AdminSection.USAGE), AdminSection.visible(listOf("kernel:billing")))
        assertFalse(AdminRights(listOf("kernel:org:admin")).undoImports)
        assertTrue(AdminRights(listOf("kernel:imports")).undoImports)
    }

    // ---- people --------------------------------------------------------------------------

    @Test
    fun pagingReachesTheLastOfTwelveHundredPeopleAndNeverClaimsCompleteBefore() = runTest {
        val total = 1200
        val server = FakeServer { seen ->
            val page = seen.data.url.parameters["page"]!!.toInt()
            val rows = (1..100).map { i -> val n = (page - 1) * 100 + i; AdminFixtures.user("u$n", "Person $n") }
            json(AdminFixtures.people(rows, page, total))
        }
        val client = AdminClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        var page = PeoplePage()
        var reads = 0
        while (reads == 0 || page.hasMore) {
            page = client.nextPeople(UsersView.PEOPLE, page)
            reads++
            if (reads < 12) assertTrue(page.hasMore, "page $reads claims the list is complete")
        }
        assertEquals(12, reads)
        assertEquals(1200, page.rows.size)
        assertEquals("u1200", page.rows.last().id)
        assertEquals("100", server.seen.last().data.url.parameters["limit"])
        assertNull(server.seen.last().data.url.parameters["kind"])
        assertEquals(listOf("u1200"), page.matching("person 1200").map { it.id })
    }

    @Test
    fun aShortPageEndsTheListEvenWhenTheTotalSaidMore() {
        val rows = ContractJson.decodeFromString(Envelope.serializer(kotlinx.serialization.builtins.ListSerializer(sh.liaison.core.contract.ListAdminUsersDataItem.serializer())), """{"data":[${AdminFixtures.user("a", "A")}]}""").data
        val page = PeoplePage().plus(rows, 3, 1).plus(emptyList(), 3, 2)
        assertFalse(page.hasMore)
        assertEquals(1, page.rows.size)
    }

    @Test
    fun anImportPlaceholderReadsImportedAndIsNeverOfferedReactivate() {
        val row = ContractJson.decodeFromString(sh.liaison.core.contract.ListAdminUsersDataItem.serializer(), AdminFixtures.user("p", "Old author", "deactivated", "old.author@import.invalid"))
        assertEquals(UserStatus.IMPORTED, UserStatus.of(row.status, row.email))
        assertFalse(ImportPlaceholder.canReactivate(row))
        val real = ContractJson.decodeFromString(sh.liaison.core.contract.ListAdminUsersDataItem.serializer(), AdminFixtures.user("q", "Bob", "deactivated"))
        assertTrue(ImportPlaceholder.canReactivate(real))
        assertEquals(UserStatus.DEACTIVATED, UserStatus.of(real.status, real.email))
    }

    @Test
    fun inviteChecksItsFieldsAndARetrySendsTheSameKey() = runTest {
        assertEquals(InviteProblem.NO_EMAIL, InviteDraft(" ", "r").problem())
        assertEquals(InviteProblem.BAD_EMAIL, InviteDraft("ada@", "r").problem())
        assertEquals(InviteProblem.NO_ROLE, InviteDraft("ada@example.com", null).problem())
        var calls = 0
        val server = FakeServer { seen ->
            calls++
            when {
                seen.bodyString("roleId") == "r-big" -> error(HttpStatusCode.Forbidden, "FORBIDDEN", "Cannot assign a role with more permissions")
                seen.bodyString("email") == "bob@example.com" -> error(HttpStatusCode.Conflict, null, "User already exists")
                calls == 1 -> error(HttpStatusCode.ServiceUnavailable, null)
                else -> json("""{"data":{"id":"inv-1"}}""", HttpStatusCode.Created, "Idempotent-Replay" to "true")
            }
        }
        val client = AdminClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val keys = sh.liaison.core.api.RequestKeys()
        val draft = InviteDraft("Ada@Example.com ", "r1")
        runCatching { client.invite(draft, keys.key("invite", draft.payload)) }
        assertEquals(InviteOutcome.Sent("Ada@Example.com"), client.invite(draft, keys.key("invite", draft.payload)))
        val sent = server.seen.filter { it.path == "/api/admin/invites" }
        assertTrue(sent.size >= 2)
        assertEquals(1, sent.mapNotNull { it.header("Idempotency-Key") }.toSet().size)
        assertEquals(InviteOutcome.Outranked, client.invite(InviteDraft("c@example.com", "r-big"), "k2"))
        assertIs<InviteOutcome.Exists>(client.invite(InviteDraft("bob@example.com", "r1"), "k3"))
    }

    @Test
    fun deactivateAsksWhoTakesOverThenSendsTheAnswerAndShowsTheLastAdminRefusal() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/admin/users/u1/deactivate" ->
                    if (seen.body.contains("accountsTo")) json("""{"data":{"id":"u1","message":"ok"}}""")
                    else error(HttpStatusCode.Conflict, "accounts_to_required", "Ada manages 3 companies (A, B, C) and owns 2 open deals (D-1, D-2). Say who takes them over.")
                "/api/admin/users/u2/deactivate" -> error(HttpStatusCode.Conflict, "last_admin", "Cannot deactivate the last admin")
                else -> noContent()
            }
        }
        val client = AdminClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(DeactivateOutcome.AskAccountsTo(3, 2), client.deactivate("u1", null))
        assertEquals(DeactivateOutcome.Done, client.deactivate("u1", AccountsTo.Nobody))
        assertEquals(JsonNull, server.seen.last().json["accountsTo"])
        assertEquals(DeactivateOutcome.Done, client.deactivate("u1", AccountsTo.Person("u9")))
        assertEquals("u9", server.seen.last().bodyString("accountsTo"))
        assertEquals(DeactivateOutcome.Refused("last_admin", "Cannot deactivate the last admin"), client.deactivate("u2", null))
    }

    // ---- access --------------------------------------------------------------------------

    @Test
    fun capabilitiesGroupKernelFirstWithTheAppWildcardApartAndFilter() {
        val catalog = ContractJson.decodeFromString(Envelope.serializer(kotlinx.serialization.builtins.ListSerializer(GetScopeCatalogDataItem.serializer())), AdminFixtures.SCOPES).data
        val groups = Capabilities.groups(catalog)
        assertEquals(listOf("kernel", "tickets"), groups.map { it.app })
        assertEquals("tickets", groups[1].wildcard?.scope)
        assertEquals(listOf("tickets:read", "tickets:write"), groups[1].scopes.map { it.scope })
        assertEquals(3, groups[1].grantedCount(setOf("tickets")))
        assertEquals(1, groups[1].grantedCount(setOf("tickets:read")))
        assertEquals(listOf("tickets"), Capabilities.filter(groups, "write").map { it.app })
    }

    @Test
    fun aPersonsScopesSayWhatIsDirectAndWhatIsInheritedAndDimensionsFollowTheCatalogOrder() {
        val user = ContractJson.decodeFromString(Envelope.serializer(GetAdminUserData.serializer()), AdminFixtures.PERSON).data
        val scopes = EffectiveScope.of(user)
        assertEquals(EffectiveScope("kernel:org:admin", true, emptyList(), false), scopes[0])
        assertEquals(listOf("Sales"), scopes[1].viaRoles)
        val catalog = ContractJson.decodeFromString(Envelope.serializer(kotlinx.serialization.builtins.ListSerializer(sh.liaison.core.contract.GetDimensionCatalogDataItem.serializer())), AdminFixtures.DIMENSIONS).data
        val row = DimensionGrantRow.ofUser(user, catalog).single()
        assertEquals(listOf("EU"), row.direct)
        assertEquals(listOf("Sales" to listOf("US")), row.inherited)
        assertEquals(listOf("EU", "US", "APAC"), row.choices)
    }

    @Test
    fun quickTogglesEndInTheLastChosenState() = runTest {
        val writes = mutableListOf<Pair<String, Boolean>>()
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        val queue = ToggleQueue { key, on ->
            writes += key to on
            if (writes.size == 1) gate.await()
        }
        val first = async { queue.set("tickets:read", true) }
        yield()
        val second = async { queue.set("tickets:read", false) }
        val third = async { queue.set("tickets:read", true) }
        val fourth = async { queue.set("tickets:read", false) }
        yield()
        assertFalse(queue.shown("tickets:read", server = true))
        gate.complete(Unit)
        first.await(); second.await(); third.await(); fourth.await()
        assertEquals(false, writes.last().second)
        assertTrue(writes.size <= 2, "intermediate wishes were sent: $writes")
    }

    @Test
    fun revokesAndRemovalsAnswered404AreDoneAndARoleWithMembersIsRefusedInTheServersWords() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/admin/roles/r1" -> error(HttpStatusCode.Conflict, "ROLE_HAS_MEMBERS", "Cannot delete a role with active members")
                else -> error(HttpStatusCode.NotFound, "not_found")
            }
        }
        val client = AdminClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        client.setRoleScope("r2", "tickets:read", on = false)
        client.setUserScope("u1", "tickets:read", on = false)
        client.setRole("u1", "r2", on = false)
        client.setUserDimension("u1", "region", emptyList())
        assertEquals(RoleDeleteOutcome.Refused("ROLE_HAS_MEMBERS", "Cannot delete a role with active members"), client.deleteRole("r1"))
        assertEquals(RoleDeleteOutcome.Deleted, client.deleteRole("r9"))
    }

    @Test
    fun aRoleCreateAndAnExportStartCarryTheirKeyAndAnswerTheId() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/admin/roles" -> json("""{"data":{"id":"r9"}}""", HttpStatusCode.Created, "Idempotent-Replay" to "true")
                "/api/org/export" -> json("""{"data":{"id":"x1","status":"queued"}}""", HttpStatusCode.Accepted)
                else -> noContent()
            }
        }
        val client = AdminClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals("r9", client.createRole(" Sales ", "", "k-1"))
        assertEquals("k-1", server.seen[0].header("Idempotency-Key"))
        assertEquals("Sales", server.seen[0].bodyString("name"))
        assertEquals("x1", client.startExport("k-2"))
        assertEquals("k-2", server.seen[1].header("Idempotency-Key"))
    }

    // ---- org -----------------------------------------------------------------------------

    @Test
    fun anExpiredExportShowsExpiredWithoutDownloadAndATooLargeOneSaysWhy() {
        val now = kotlin.time.Instant.parse("2026-12-02T10:00:00Z").toEpochMilliseconds()
        fun row(j: String) = ExportRow.of(ContractJson.decodeFromString(ListOrgExportsDataItem.serializer(), j), now)
        val ready = row(AdminFixtures.export("a", "completed", "2026-12-08T10:00:00Z"))
        assertEquals(ExportState.READY, ready.state)
        assertTrue(ready.canDownload)
        val expired = row(AdminFixtures.export("b", "completed", "2026-12-01T10:00:00Z"))
        assertEquals(ExportState.EXPIRED, expired.state)
        assertFalse(expired.canDownload)
        assertNull(expired.expiresAt)
        val failed = row(AdminFixtures.export("c", "failed", error = "EXPORT_TOO_LARGE: 70000 files"))
        assertEquals("kernel.orgExport.failedTooLarge", failed.failureKey)
        assertNull(failed.bytes)
        assertTrue(ExportRow.anyRunning(listOf(ready, row(AdminFixtures.export("d", "running")))))
    }

    @Test
    fun aDownloadLinkGetsTheBearerOnlyOnTheServersOwnOrigin() {
        val origin = "https://acme.liaison.sh"
        assertTrue(ExportDownload.of("/api/org/export/a/file?t=1", origin, 300, 0).sendsBearer)
        val storage = ExportDownload.of("https://bucket.s3.example.com/a.zip?sig=x", origin, 300, 0)
        assertFalse(storage.sendsBearer)
        assertEquals(300_000, storage.expiresAtMs)
        assertFalse(ExportDownload.of("https://acme.liaison.sh.evil.com/a.zip", origin, 300, 0).sendsBearer)
    }

    @Test
    fun importRunsSumTheirCountsAndOfferUndoOnceEnded() {
        fun run(s: String) = ImportRunRow.of(ContractJson.decodeFromString(ListImportsDataItem.serializer(), AdminFixtures.run("i1", s)))
        val done = run("done")
        assertEquals(Triple(5L, 1L, 1L), Triple(done.created, done.skipped, done.failed))
        assertTrue(done.undoable)
        assertFalse(run("running").undoable)
        assertEquals("kernel.imports.status.undone", run("undone").statusKey)
        assertEquals("kernel.imports.errors.already_undone", ImportRunRow.undoErrorKey("already_undone"))
        assertEquals("kernel.imports.undoFailed", ImportRunRow.undoErrorKey("weird"))
    }

    @Test
    fun aMultipartUploadSendsNoBearerToStorageAndResumesOnlyTheMissingParts() = runTest {
        val puts = mutableListOf<Pair<String, Map<String, String>>>()
        var failPart2 = true
        val transport = object : FileTransport {
            override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit): Int {
                puts += url to headers
                if (url.endsWith("part=2") && failPart2) { failPart2 = false; return 500 }
                return 200
            }

            override suspend fun get(url: String, headers: Map<String, String>): TransferAnswer = error("unused")
        }
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/imports/uploads" -> json("""{"data":{"id":"up1","mode":"multipart","status":"uploading","filename":"a.csv","mimeType":"text/csv","size":25,
                    "partSize":10,"partCount":3,"expiresAt":"2026-12-03T00:00:00Z","fileId":null,
                    "parts":[{"partNumber":1,"url":"https://store.example.com/up1?part=1"},{"partNumber":2,"url":"https://store.example.com/up1?part=2"}]}}""")
                "/api/imports/uploads/up1/sign" -> json("""{"data":{"parts":[{"partNumber":2,"url":"https://store.example.com/up1?part=2&again"},{"partNumber":3,"url":"https://store.example.com/up1?part=3"}]}}""")
                "/api/imports/uploads/up1" -> json("""{"data":{"id":"up1","mode":"multipart","status":"uploading","filename":"a.csv","mimeType":"text/csv","size":25,
                    "partSize":10,"partCount":3,"expiresAt":"2026-12-03T00:00:00Z","fileId":null,"received":[{"partNumber":1,"size":10}],"missing":[2,3]}}""")
                "/api/imports/uploads/up1/complete" -> json("""{"data":{"id":"up1","mode":"multipart","status":"complete","filename":"a.csv","mimeType":"text/csv","size":25,
                    "partSize":10,"partCount":3,"expiresAt":"2026-12-03T00:00:00Z","fileId":"f1"}}""")
                else -> error(HttpStatusCode.NotFound, null)
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val source = object : ImportSource {
            override val name = "a.csv"
            override val mimeType = "text/csv"
            override val size = 25L
            override suspend fun read(offset: Long, length: Int) = ByteArray(length)
        }
        val fileId = ImportUploader(api, transport, sleep = {}).upload(source, "k-up")
        assertEquals("f1", fileId)
        assertEquals("k-up", server.seen.first().header("Idempotency-Key"))
        assertTrue(puts.all { it.second.isEmpty() }, "a storage PUT carried headers: $puts")
        // Part 1 went once; part 2 failed then went under a fresh URL; part 3 once.
        assertEquals(1, puts.count { it.first.endsWith("part=1") })
        assertTrue(puts.any { it.first.endsWith("part=2&again") })
    }

    // ---- usage ---------------------------------------------------------------------------

    @Test
    fun theCreditsCardIsCalmAndOnlyOnAManagedWorkspace() {
        fun balance(pct: Double, mode: String = "managed") = ContractJson.decodeFromString(
            sh.liaison.core.contract.GetCreditBalanceData.serializer(),
            """{"tier":"team","mode":"$mode","credits":{"included":"800","purchased":"200","total":"1000"},
            "period":{"usedPercent":$pct,"usedThisPeriod":"10","availableThisPeriod":"1000","start":null,"end":"2026-12-05T00:00:00Z"}}""",
        )
        val now = kotlin.time.Instant.parse("2026-12-02T12:00:00Z").toEpochMilliseconds()
        assertEquals(CreditLevel.OK, CreditsCard.of(balance(10.0), now)!!.level)
        assertEquals(3, CreditsCard.of(balance(10.0), now)!!.resetsInDays)
        assertEquals(CreditLevel.RUNNING_LOW, CreditsCard.of(balance(81.0), now)!!.level)
        assertEquals(CreditLevel.DEPLETED, CreditsCard.of(balance(120.0), now)!!.level)
        assertNull(CreditsCard.of(balance(10.0, "self_hosted"), now))
        assertEquals("kernel.settingsUi.txn.topUp", TransactionKind.key("top_up"))
    }

    @Test
    fun transactionsLoadMoreToTheFirstAndStopWhenTheCursorBringsNothingNew() = runTest {
        val server = FakeServer { seen ->
            when (seen.data.url.parameters["cursor"]) {
                null -> json("""{"data":{"items":[{"id":"t2","amount":"-1","createdAt":"2026-12-02T00:00:00Z","type":"usage"}],"cursor":"c1","hasMore":true}}""")
                else -> json("""{"data":{"items":[{"id":"t1","amount":"100","createdAt":"2026-12-01T00:00:00Z","type":"top_up"}],"cursor":null,"hasMore":false}}""")
            }
        }
        val client = AdminClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        var pages = client.nextTransactions(TransactionPages(), UsageFilters(type = "usage"))
        assertTrue(pages.hasMore)
        assertEquals("usage", server.seen[0].data.url.parameters["type"])
        pages = client.nextTransactions(pages, UsageFilters(type = "usage"))
        assertFalse(pages.hasMore)
        assertEquals(listOf("t2", "t1"), pages.rows.map { it.id })
    }

    // ---- documents -----------------------------------------------------------------------

    @Test
    fun aRuleDraftSendsOnlyFilledConditionsWithCountriesUpperCased() {
        val d = RuleDraft(name = "EU parcels", sku = "A-1, B-2;C-3", countryIso2 = "fr de", carrier = " ")
        val w = d.whenJson()
        assertEquals(listOf("sku", "countryIso2"), w.keys.toList())
        assertEquals(listOf("FR", "DE"), w["countryIso2"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals("kernel.documentsUi.ruleName", RuleDraft().problem())
        assertEquals("jira", ImportLabel.of(" Jira ", "x"))
        assertEquals("freshdesk-tickets", ImportLabel.of("", "Freshdesk tickets"))
    }

    // ---- links ---------------------------------------------------------------------------

    @Test
    fun adminLinksOpenTheirSectionAboveSettingsAndAnItemAboveItsList() {
        assertEquals(Destination.AdminSettings("users"), Router.parseWebPath("/settings/admin/users"))
        assertEquals(Destination.AdminSettings("users", "u1"), Router.parseWebPath("/settings/admin/users/u1"))
        assertEquals(Destination.AdminSettings("usage"), Router.parseWebPath("/settings/usage"))
        assertEquals(Destination.AdminSettings("system"), Router.parseWebPath("/settings/system"))
        assertEquals(Destination.AdminSettings("documents", "t1"), Router.parseWebPath("/settings/admin/documents/t1"))
        assertNull(Router.parseWebPath("/settings/admin/usage"))
        assertNull(Router.parseWebPath("/settings/admin/org/x"))
        assertNull(Router.parseWebPath("/settings/admin/users/a/b"))
        assertNull(Router.parseWebPath("/settings/billing"))
        assertEquals(
            listOf(Destination.Settings, Destination.AdminSettings("roles"), Destination.AdminSettings("roles", "r1")),
            Router.backStackFor(Destination.AdminSettings("roles", "r1")),
        )
        assertEquals(listOf(Destination.Settings, Destination.AdminSettings("org")), Router.backStackFor(Destination.AdminSettings("org")))
    }

    @Test
    fun aTemplatesRecordTypeReadsAsItsLabel() {
        val types = listOf(
            sh.liaison.core.contract.ListDocumentRecordTypesDataItem(app = "invoicing", entity = "document", fields = emptyList(), label = "Invoice", recordType = "invoicing:document"),
        )
        assertEquals("Invoice", TemplateList.recordTypeLabel("invoicing:document", types))
        assertEquals("Agreement", TemplateList.recordTypeLabel("agreements:agreement", types), "a type that does not print: its entity in words")
        assertEquals("Purchase order", TemplateList.recordTypeLabel("invoicing:purchase_order", types))
        assertNull(TemplateList.recordTypeLabel(null, types))
    }
}
