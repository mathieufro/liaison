// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.admin

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.admin.AdminRights
import sh.liaison.core.admin.AdminSection
import sh.liaison.core.admin.ExportRow
import sh.liaison.core.admin.ImportRunRow
import sh.liaison.core.admin.InviteDraft
import sh.liaison.core.admin.OrgDraft
import sh.liaison.core.admin.PeoplePage
import sh.liaison.core.admin.TransactionPages
import sh.liaison.core.admin.UsersView
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.Envelope
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetCreditBalanceData
import sh.liaison.core.contract.GetCreditUsageData
import sh.liaison.core.contract.GetDimensionCatalogDataItem
import sh.liaison.core.contract.GetDocumentTemplateData
import sh.liaison.core.contract.GetOrgData
import sh.liaison.core.contract.GetOrgUsageData
import sh.liaison.core.contract.GetRoleData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.GetVersionCheckData
import sh.liaison.core.contract.ListAdminUsersDataItem
import sh.liaison.core.contract.ListCreditTransactionsDataItemsItem
import sh.liaison.core.contract.ListDocumentTemplateRulesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListOrgExportsDataItem
import sh.liaison.core.contract.ListRolesDataItem
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/** The clock the goldens read expiry and resets against (2026-12-02 10:00 UTC). */
private const val NOW = 1_796_205_600_000L

private fun <T> one(json: String, s: KSerializer<T>): T = ContractJson.decodeFromString(s, json)

private fun <T> many(json: String, s: KSerializer<T>): List<T> = ContractJson.decodeFromString(ListSerializer(s), json)

/** Server-shaped admin answers (the shapes the api contract validates). */
private object Ad {
    fun user(id: String, name: String, status: String = "active", email: String = "${name.lowercase()}@example.com", role: String = "Sales") =
        """{"id":"$id","email":"$email","name":"$name","status":"$status","createdAt":"2026-01-01T00:00:00Z","roles":[{"id":"r-$role","name":"$role"}]}"""

    val people = many("[${user("u1", "Ada")},${user("u2", "Bob", "deactivated")},${user("u3", "Chen", role = "Admin")}]", ListAdminUsersDataItem.serializer())
    val imported = many("[${user("p1", "Old author", "deactivated", "old.author@import.invalid")}]", ListAdminUsersDataItem.serializer())

    val person = one(
        """{"id":"u1","email":"ada@example.com","name":"Ada","status":"active","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z",
        "deniedApps":[],"roles":[{"id":"r-sales","name":"Sales","description":null}],
        "effectiveScopes":[{"scope":"kernel:org:admin","direct":true,"fromRoles":[],"everyMember":false,"mcpAccess":false},
          {"scope":"tickets:read","direct":false,"fromRoles":["Sales"],"everyMember":false,"mcpAccess":false},
          {"scope":"kernel:threads:write","direct":false,"fromRoles":[],"everyMember":true,"mcpAccess":false}],
        "dimensions":{"region":{"direct":["EU"],"inherited":[{"roleId":"r-sales","roleName":"Sales","values":["US"]}]}}}""",
        GetAdminUserData.serializer(),
    )

    val roles = many(
        """[{"id":"r-sales","name":"Sales","description":"Works the pipeline","memberCount":4,"scopeCount":6},
        {"id":"r-admin","name":"Admin","description":null,"memberCount":1,"scopeCount":1},
        {"id":"r-empty","name":"Interns","description":null,"memberCount":0,"scopeCount":0}]""",
        ListRolesDataItem.serializer(),
    )

    val dims = many("""[{"key":"region","app":"kernel","type":"enum","label":"Region","description":"Sales region","values":["US","EU","APAC"]}]""", GetDimensionCatalogDataItem.serializer())

    val catalog = many(
        """[{"scope":"kernel:users:admin","app":"kernel","description":"Manage people"},{"scope":"tickets","app":"tickets","description":"Everything in tickets"},
        {"scope":"tickets:read","app":"tickets","description":"Read tickets"},{"scope":"tickets:write","app":"tickets","description":"Reply and change tickets"}]""",
        GetScopeCatalogDataItem.serializer(),
    )

    val role = one(
        """{"id":"r-sales","name":"Sales","description":"Works the pipeline","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z",
        "scopes":[{"scope":"tickets:read","grantedAt":"2026-01-01T00:00:00Z"}],"dimensionGrants":[{"dimensionKey":"region","values":["US"]}],
        "members":[{"id":"u1","name":"Ada","email":"ada@example.com","status":"active"},{"id":"u4","name":"Dan","email":"dan@example.com","status":"active"}]}""",
        GetRoleData.serializer(),
    )

    val org = one(
        """{"id":"o1","name":"Acme","slug":"acme","timezone":"Europe/Paris","defaultLocale":"fr","demo":false,"createdAt":"2026-01-01T00:00:00Z",
        "settings":{},"updateChecksEnabled":true,"updatedAt":"2026-01-01T00:00:00Z"}""",
        GetOrgData.serializer(),
    )

    val usage = one(
        """{"seats":{"used":12,"limit":25},"storageGb":{"used":3.2,"limit":50},"mailboxes":{"used":2,"limit":null},"jobsThisHour":{"used":10,"limit":null},
        "appRunsToday":{"used":5,"limit":null},"appCpuMsToday":{"used":100,"limit":null},"appBridgeCallsToday":{"used":20,"limit":null},
        "storageEstimate":{"usedGb":12.4,"limitGb":50,"measuredAt":"2026-12-02T02:00:00Z","overCap":false,"partial":false}}""",
        GetOrgUsageData.serializer(),
    )

    fun export(id: String, status: String, expiresAt: String? = null, error: String? = null) =
        """{"id":"$id","status":"$status","createdAt":"2026-12-01T10:00:00Z","requestedVia":"settings","requestedByName":"Ada","bytes":${if (status == "completed") 524288000 else "null"},
        "completedAt":null,"error":${error?.let { "\"$it\"" } ?: "null"},"expiresAt":${expiresAt?.let { "\"$it\"" } ?: "null"},"requestedBy":"u1"}"""

    val exports = many("[${export("x1", "completed", "2026-12-08T10:00:00Z")},${export("x2", "completed", "2026-11-30T10:00:00Z")},${export("x3", "failed", error = "EXPORT_TOO_LARGE")}]", ListOrgExportsDataItem.serializer())

    fun run(id: String, status: String, label: String) = """{"id":"$id","orgId":"o1","status":"$status","sourceLabel":"$label","createdAt":"2026-12-01T10:00:00Z",
        "counts":{"ticket":{"created":120,"skipped":4,"failed":1}},"cancelRequested":false,"dryRun":false,"errors":[],"kindSet":["ticket"],"mode":"api",
        "placeholders":false,"report":{},"source":{},"startedBy":"u1"}"""

    val runs = many("[${run("i1", "done", "jira")},${run("i2", "running", "freshdesk")}]", ListImportsDataItem.serializer())

    val balance = one(
        """{"tier":"team","mode":"managed","credits":{"included":"800","purchased":"200","total":"1000"},
        "period":{"usedPercent":84,"usedThisPeriod":"840","availableThisPeriod":"1000","start":"2026-11-20T00:00:00Z","end":"2026-12-20T00:00:00Z"}}""",
        GetCreditBalanceData.serializer(),
    )

    val activity = one(
        """{"buckets":[{"date":"2026-11-28","total":"12","models":{}},{"date":"2026-11-29","total":"30","models":{}},{"date":"2026-11-30","total":"8","models":{}},
        {"date":"2026-12-01","total":"22","models":{}},{"date":"2026-12-02","total":"5","models":{}}],"mode":"managed","totalCredits":"77"}""",
        GetCreditUsageData.serializer(),
    )

    val txns = many(
        """[{"id":"t1","amount":"-2.4","createdAt":"2026-12-02T09:00:00Z","type":"usage","model":"Auto","userName":"Ada"},
        {"id":"t2","amount":"200","createdAt":"2026-12-01T09:00:00Z","type":"top_up","userName":"Ada"},
        {"id":"t3","amount":"800","createdAt":"2026-11-20T00:00:00Z","type":"monthly_reset"}]""",
        ListCreditTransactionsDataItemsItem.serializer(),
    )

    val version = one(
        """{"running":"1.42.0","latest":"1.43.1","latestUrl":"https://example.com/releases/1.43.1","channel":"release","enabled":true,"updateAvailable":true,"securityUpdate":true,"stale":false}""",
        GetVersionCheckData.serializer(),
    )

    private const val TPL = """"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","fields":[],"mapping":{}"""
    val templates = many(
        """[{"id":"t1","name":"Packing slip","kind":"rich_text","recordType":"shipping:shipment","enabled":true,$TPL},
        {"id":"t2","name":"Customs declaration","kind":"pdf_form","recordType":"shipping:shipment","enabled":false,$TPL},
        {"id":"t3","name":"Letter","kind":"rich_text","enabled":true,$TPL}]""",
        ListDocumentTemplatesDataItem.serializer(),
    )
    val template = one("""{"id":"t1","name":"Packing slip","kind":"rich_text","recordType":"shipping:shipment","enabled":true,$TPL}""", GetDocumentTemplateData.serializer())
    val rules = many(
        """[{"id":"ru1","name":"EU parcels","recordType":"shipping:shipment","templateIds":["t1"],"enabled":true,"when":{"countryIso2":["FR","DE"],"sku":["A-1"]},
        "createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z","note":null}]""",
        ListDocumentTemplateRulesDataItem.serializer(),
    )
}

private val NO_PEOPLE = PeopleActions({}, {}, {}, {}, {}, {}, {})
private val NO_PERSON = PersonActions({}, {}, {}, { _, _ -> }, { _, _ -> }, { _, _ -> }, { _, _ -> }, {}, {}, {}, {}, { _, _ -> }, {}, {})
private val NO_ROLE = RoleActions({}, {}, {}, { _, _ -> }, { _, _ -> }, {}, {}, {})
private val NO_ORG = OrgActions({}, {}, {}, {}, {}, {}, {}, {})
private val NO_USAGE = UsageActions({}, {}, {}, {}, {}, {})
private val NO_TEMPLATE = TemplateActions({}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {})

/**
 * The admin screens (index, people with Load more, imported view, invite with the server's
 * refusal, a person, roles, a role's grouped capabilities, the org page with exports and
 * imports, usage with a calm running-low card and no purchase control, system, templates and
 * a template's rules, a failed read) in light/dark at font scale 1.0 and 2.0, with the kit's
 * semantics contract. Clock and zone pinned. Goldens: src/test/screenshots/p5_admin_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class AdminScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() {
        variant.apply()
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"))
        java.util.Locale.setDefault(java.util.Locale.US)
    }

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) { content() }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p5_admin_${name}_${variant.id}.png")
    }

    @Test
    fun index() = shot("index", AdminTags.section("users")) { AdminIndexScreen(AdminSection.entries, false, {}) {} }

    @Test
    fun people() = shot("people", AdminTags.LOAD_MORE) {
        PeopleScreen(PeopleState(page = Load(PeoplePage(Ad.people, total = 1200, page = 1), loading = false), importedCount = 1), false, NO_PEOPLE)
    }

    @Test
    fun imported() = shot("imported", AdminTags.person("p1")) {
        PeopleScreen(PeopleState(view = UsersView.IMPORTED, page = Load(PeoplePage(Ad.imported, total = 1, page = 1), loading = false), importedCount = 1), false, NO_PEOPLE)
    }

    @Test
    fun peopleFailedOffline() = shot("peopleFailed", AdminTags.FAILED) {
        PeopleScreen(PeopleState(page = Load(null, loading = false, failed = Problem.OFFLINE)), true, NO_PEOPLE)
    }

    @Test
    fun invite() = shot("invite", AdminTags.INVITE_PROBLEM) {
        InviteScreen(
            InviteState(InviteDraft("dana@example.com", "r-admin"), Load(Ad.roles, loading = false), problem = InviteProblemView.Key(sh.liaison.mobile.R.string.kernel_settingsUi_youCanTAssignARole)),
            false, {}, {}, {}, {}, {},
        )
    }

    @Test
    fun person() = shot("person", AdminTags.personRole("r-sales")) {
        PersonScreen(
            PersonState(Load(Ad.person, loading = false), roles = Ad.roles, dimensions = Ad.dims, hiddenApps = listOf("tickets"), apps = listOf("calendar", "tickets"), selfId = "u9"),
            Ad.people, false, NO_PERSON,
        )
    }

    @Test
    fun roles() = shot("roles", AdminTags.role("r-sales")) { RolesScreen(Load(Ad.roles, loading = false), false, {}, {}, {}, {}) }

    @Test
    fun role() = shot("role", AdminTags.capability("tickets:read")) {
        RoleScreen(RoleState(Load(Ad.role, loading = false), Ad.catalog, Ad.dims), false, NO_ROLE)
    }

    @Test
    fun org() = shot("org", AdminTags.ORG_SAVE) {
        OrgScreen(
            OrgState(
                org = Load(Ad.org, loading = false), draft = OrgDraft("Acme", "Europe/Paris", "fr"), usage = Load(Ad.usage, loading = false),
                exports = Load(Ad.exports.map { ExportRow.of(it, NOW) }, loading = false), imports = Load(Ad.runs.map(ImportRunRow::of), loading = false),
                rights = AdminRights(listOf("kernel")),
            ),
            false, NO_ORG,
        )
    }

    @Test
    fun usage() = shot("usage", AdminTags.CREDITS) {
        UsageScreen(
            UsageState(Load(Ad.balance, loading = false), activity = Load(Ad.activity, loading = false), transactions = Load(TransactionPages(Ad.txns, "c", true), loading = false)),
            false, NOW, NO_USAGE,
        )
    }

    @Test
    fun system() = shot("system", AdminTags.RELEASE_NOTES) {
        SystemScreen(SystemState(Load(Ad.version, loading = false), updateChecks = true), false, {}, {}, {}, {})
    }

    @Test
    fun templates() = shot("templates", AdminTags.template("t1")) { TemplatesScreen(Load(Ad.templates, loading = false), false, {}, {}, emptyList()) {} }

    @Test
    fun template() = shot("template", AdminTags.PREVIEW) {
        TemplateScreen(TemplateState(Load(Ad.template, loading = false), Load(Ad.rules, loading = false)), false, NO_TEMPLATE)
    }

    @Test
    fun theUsagePageHasNoPurchaseControl() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                UsageScreen(UsageState(Load(Ad.balance, loading = false), activity = Load(Ad.activity, loading = false), transactions = Load(TransactionPages(Ad.txns), loading = false)), false, NOW, NO_USAGE)
            }
        }
        // S14: no Change plan, Upgrade, Downgrade, Contact sales, Enterprise or top-up control.
        for (word in listOf("Change plan", "Upgrade", "Downgrade", "Contact sales", "Enterprise", "Buy", "Top up")) {
            assertEquals(word, 0, compose.onAllNodes(androidx.compose.ui.test.hasText(word, substring = true, ignoreCase = true)).fetchSemanticsNodes().size)
        }
    }
}
