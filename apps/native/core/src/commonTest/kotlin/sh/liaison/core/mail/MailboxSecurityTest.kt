// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.contract.ListMailAccountsDataItem

/** The mail accounts section's security and access flows over the existing routes (no crypto on the phone). */
class MailboxSecurityTest {
    private val now = 1_764_936_000_000L
    private val withPassword = MailboxSecurity(allowPrivate = true, hasMailboxPassword = true)

    private fun account(id: String, owner: String = "user", provider: String = "gmail", extra: String = "") =
        Json { ignoreUnknownKeys = true }.decodeFromString(
            ListMailAccountsDataItem.serializer(),
            """{"id":"$id","emailAddress":"$id@example.test","ownerType":"$owner","provider":"$provider","syncStatus":"idle",
                "unreadCount":0,"messagesSynced":0,"allowedImageSenderDomains":[],"connectedAccountId":"c-$id"$extra}""",
        )

    private val identity =
        """{"attestation":"a","createdAt":"2026-12-01T00:00:00Z","ecdhPublicKey":"e","id":"i1","keyId":1,"signPublicKey":"s","status":"active"}"""

    @Test
    fun setUpMakePrivateAndMakeTransparentFollowTheWeb() {
        val waiting = account("w", extra = ""","encryptionState":"pending_enrollment"""")
        // No mailbox password yet: the phone sets one up (keys made on the device).
        assertEquals(listOf(MailAccountAction.CHOOSE_MAILBOX_PASSWORD, MailAccountAction.DISCONNECT), MailAccountsSettings.row(waiting, now).actions)
        assertEquals(listOf(MailAccountAction.SET_UP_MAILBOX, MailAccountAction.DISCONNECT), MailAccountsSettings.row(waiting, now, withPassword).actions)

        val transparent = account("t", extra = ""","encryptionState":"managed"""")
        assertEquals(
            listOf(MailAccountAction.MAKE_PRIVATE, MailAccountAction.SYNC_NOW, MailAccountAction.DISCONNECT),
            MailAccountsSettings.row(transparent, now, withPassword).actions,
        )
        // Without a password the move starts by choosing one (web MailAccounts), so it is offered.
        assertTrue(MailAccountAction.MAKE_PRIVATE in MailAccountsSettings.row(transparent, now, withPassword.copy(hasMailboxPassword = false)).actions)
        // The organization does not allow private mailboxes: no switch.
        assertFalse(MailAccountAction.MAKE_PRIVATE in MailAccountsSettings.row(transparent, now, withPassword.copy(allowPrivate = false)).actions)

        // A move that stopped part way is finished, not started again.
        val halfway = account("h", extra = ""","encryptionState":"managed","encryptionConversion":"to_private"""")
        assertEquals(MailAccountAction.FINISH_PRIVATE, MailAccountsSettings.row(halfway, now, withPassword).actions.first())
        val toManaged = account("m", extra = ""","encryptionState":"ready","encryptionConversion":"to_managed"""")
        assertEquals(MailAccountAction.FINISH_TRANSPARENT, MailAccountsSettings.row(toManaged, now, withPassword).actions.first())

        // A private mailbox: its security panel, and Make transparent where the org allows it.
        val private = account("p", extra = ""","encryptionState":"ready"""")
        assertEquals(
            listOf(MailAccountAction.MAILBOX_SECURITY, MailAccountAction.SYNC_NOW, MailAccountAction.DISCONNECT),
            MailAccountsSettings.row(private, now, withPassword).actions,
        )
        assertEquals(
            listOf(MailAccountAction.MAKE_TRANSPARENT, MailAccountAction.MAILBOX_SECURITY, MailAccountAction.SYNC_NOW, MailAccountAction.DISCONNECT),
            MailAccountsSettings.row(private, now, withPassword.copy(canMakeTransparent = true)).actions,
        )
    }

    @Test
    fun anOrganizationMailboxHasManageAccessAndAFailingImapOneHasEditCredentials() {
        val ok = MailAccountsSettings.row(account("s", owner = "org", provider = "imap", extra = ""","encryptionState":"managed""""), now, withPassword)
        assertEquals(listOf(MailAccountAction.SYNC_NOW, MailAccountAction.MANAGE_ACCESS, MailAccountAction.DISCONNECT), ok.actions)
        val failing = MailAccountsSettings.row(account("f", owner = "org", provider = "imap", extra = ""","syncStatus":"error","lastSyncError":"auth""""), now)
        assertEquals(
            listOf(MailAccountAction.RETRY_SYNC, MailAccountAction.EDIT_CREDENTIALS, MailAccountAction.MANAGE_ACCESS, MailAccountAction.DISCONNECT),
            failing.actions,
        )
        assertEquals(MailConnectOption.SHARED_IMAP, MailAccountsSettings.editCredentialsOption(failing))
        // A refused grant is re-authorized, not retyped; a personal mailbox has neither.
        val refused = MailAccountsSettings.row(
            account("r", owner = "org", provider = "imap", extra = ""","syncStatus":"error","connectionHealth":{"status":"needs_reconnect"}"""),
            now,
        )
        assertFalse(MailAccountAction.EDIT_CREDENTIALS in refused.actions)
        assertFalse(MailAccountAction.MANAGE_ACCESS in MailAccountsSettings.row(account("m"), now).actions)
    }

    @Test
    fun editCredentialsOpensWithTheMailboxAddressWhenTheStoredSettingsNameNone() {
        // Nothing readable stored (or the read failed): the address still fills the form, as on the web.
        assertEquals(mapOf("email" to "support@acme.example"), MailAccountsSettings.credentialsPrefill(emptyMap(), "support@acme.example"))
        val stored = mapOf("imapHost" to "imap.acme.example", "imapPort" to "993", "username" to "support")
        assertEquals(stored + ("email" to "support@acme.example"), MailAccountsSettings.credentialsPrefill(stored, "support@acme.example"))
        // A stored email wins; no address adds nothing.
        assertEquals(mapOf("email" to "kept@acme.example"), MailAccountsSettings.credentialsPrefill(mapOf("email" to "kept@acme.example"), "other@acme.example"))
        assertEquals(stored, MailAccountsSettings.credentialsPrefill(stored, null))
    }

    @Test
    fun turningOnArmsOnlyWhenTheKeyringHasAnActiveIdentity() = runTest {
        var identities = "[]"
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/mailbox-keys/me" -> json("""{"data":{"identities":$identities,"wraps":[]}}""")
                "/api/mailbox-keys/arm" -> json("""{"data":{"moved":["w"]},"meta":{"importDeferredAccountIds":[]}}""")
                else -> error(HttpStatusCode.NotFound, "not_found")
            }
        }
        val client = MailAccountsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(MailSetUpOutcome.NeedsMailboxPassword, client.setUp())
        assertTrue(server.seen("/api/mailbox-keys/arm").isEmpty())
        identities = "[$identity]"
        assertEquals(MailSetUpOutcome.TurnedOn, client.setUp())
        assertEquals(HttpMethod.Post, server.seen("/api/mailbox-keys/arm").single().data.method)
    }

    @Test
    fun makePrivateCountsWhatWasReencryptedAndSaysARefusal() = runTest {
        var refuse = false
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/mailbox-keys/me" -> json("""{"data":{"identities":[$identity],"wraps":[]}}""")
                seen.path == "/api/mailbox/encryption" ->
                    json("""{"data":{"allowManaged":true,"allowPrivate":true,"canMakeTransparent":false,"canSetPolicy":false,"deploymentDefault":"managed","effective":"managed"}}""")
                refuse -> error(HttpStatusCode.Conflict, "conflict", "Private mailboxes are off.")
                seen.path == "/api/mailbox/encryption/accounts/t/make-private" ->
                    json("""{"data":{"conversations":1,"done":false,"drafts":0,"files":2,"messages":3}}""")
                else -> error(HttpStatusCode.NotFound, "not_found")
            }
        }
        val client = MailAccountsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(MailboxSecurity(allowPrivate = true, hasMailboxPassword = true), client.security())
        assertEquals(MailMakePrivateOutcome.Converted(6, done = false), client.makePrivate("t"))
        refuse = true
        assertEquals(MailMakePrivateOutcome.Refused("Private mailboxes are off."), client.makePrivate("t"))
    }

    @Test
    fun manageAccessListsEveryoneAndTheSwitchKeepsTheOtherMailboxes() = runTest {
        val grants = mutableMapOf(
            "u1" to """{"direct":{"mail:inbox":["other"]},"derived":{}}""",
            "u2" to """{"direct":{},"derived":{"mail:inbox":[{"roleId":"r1","values":["s"]}]}}""",
        )
        val server = FakeServer { seen ->
            val p = seen.path
            when {
                p == "/api/admin/users" -> json(
                    """{"data":[
                      {"createdAt":"2026-01-01T00:00:00Z","email":"zed@example.test","id":"u1","name":"Zed","roles":[],"status":"active"},
                      {"createdAt":"2026-01-01T00:00:00Z","email":"amy@example.test","id":"u2","name":"Amy","roles":[{"id":"r1","name":"Support"}],"status":"deactivated"}
                    ],"meta":{"limit":100,"page":1,"total":2}}""",
                )
                p.endsWith("/dimensions") && seen.data.method == HttpMethod.Get -> json("""{"data":${grants.getValue(p.split("/")[5])}}""")
                p == "/api/admin/roles/users/u1/dimensions" -> {
                    val values = seen.json["values"]!!.jsonArray.joinToString(",") { "\"${it.jsonPrimitive.content}\"" }
                    grants["u1"] = """{"direct":{"mail:inbox":[$values]},"derived":{}}"""
                    json("""{"data":{"dimensionKey":"mail:inbox","dimensionValues":[$values],"id":"g1","orgId":"o1","userId":"u1"}}""", HttpStatusCode.Created)
                }
                else -> error(HttpStatusCode.NotFound, "not_found")
            }
        }
        val client = MailboxAccessClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val people = client.people("s")
        // Who has access first: Amy through her role (named), Zed without.
        assertEquals(listOf("u2", "u1"), people.map { it.userId })
        assertEquals(listOf("Support"), people[0].viaRoles)
        assertTrue(people[0].inactive)
        assertFalse(people[1].hasAccess)

        val zed = client.set("u1", "s", on = true)
        assertTrue(zed.direct)
        val sent = server.seen("/api/admin/roles/users/u1/dimensions").single { it.data.method == HttpMethod.Post }
        assertEquals("mail:inbox", sent.bodyString("dimension"))
        assertEquals(listOf("other", "s"), sent.json["values"]!!.jsonArray.map { it.jsonPrimitive.content })
    }

    @Test
    fun theSwitchOffRemovesOnlyThisMailbox() {
        val g = sh.liaison.core.contract.GetUserDimensionGrantsData(derived = emptyMap(), direct = mapOf("mail:inbox" to listOf("a", "s")))
        assertEquals(listOf("a"), MailboxAccess.nextValues(g, "s", on = false))
        assertEquals(listOf("a", "s"), MailboxAccess.nextValues(g, "s", on = true))
    }
}
