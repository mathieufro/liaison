// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.tickets.InboxCounts
import sh.liaison.core.tickets.InboxUnread
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketAttachment
import sh.liaison.core.tickets.TicketContact
import sh.liaison.core.tickets.TicketInbox
import sh.liaison.core.tickets.TicketMessage
import sh.liaison.core.tickets.TicketPerson
import sh.liaison.core.tickets.TicketPermissions
import sh.liaison.core.tickets.TicketReader
import sh.liaison.core.tickets.TicketView
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shell.LocalNow
import sh.liaison.mobile.shell.LocalToday
import sh.liaison.mobile.shell.LocalZone

/** Sample tickets (test data, not app copy), shaped as the server's projection. */
object TicketSamples {
    val NOW: Instant = Instant.parse("2026-11-29T10:00:00Z")
    val ALL = TicketPermissions(read = true, write = true, reply = true, close = true)
    val ROWS = listOf(
        Ticket(
            id = "t1", handle = "ACME-T-1042", subject = "Parcel arrived damaged", status = "open", priority = "high",
            unread = true, lastInboundAt = "2026-11-29T09:12:00Z", lastMessageAt = "2026-11-29T09:12:00Z",
            slaDeadline = "2026-11-29T11:00:00Z", sourceInboxId = "in1",
            contact = TicketContact("c1", "Ada Customer", "ada@example.com"),
        ),
        Ticket(
            id = "t2", handle = "ACME-T-1039", subject = "Invoice address change", status = "awaiting_customer",
            lastInboundAt = "2026-11-27T08:00:00Z", lastOutboundAt = "2026-11-28T16:20:00Z", lastMessageAt = "2026-11-28T16:20:00Z",
            assignee = TicketPerson("u2", "Lin Park"), sourceInboxId = "in1", contact = TicketContact("c2", "Northwind Studio", null),
        ),
        Ticket(
            id = "t3", handle = "ACME-T-1031", subject = "Where is my order? It was supposed to arrive last week and the tracking page has not moved since",
            status = "open", lastInboundAt = "2026-11-20T08:00:00Z", lastMessageAt = "2026-11-20T08:00:00Z", slaBreachedAt = "2026-11-21T08:00:00Z",
        ),
    )
    val INBOX = TicketsInboxState(
        rows = ROWS,
        loading = false,
        counts = mapOf(TicketView.NEEDS_ATTENTION to 4, TicketView.AWAITING_CUSTOMER to 2, TicketView.FOLLOW_UPS to 1, TicketView.CLOSED to 12, TicketView.ALL_OPEN to 9),
        inboxes = listOf(TicketInbox("in1", "Support")),
        unread = InboxCounts(listOf(InboxUnread("in1", 1)), 1),
        permissions = ALL,
        drafts = setOf("t2"),
    )
    val DETAIL = TicketScreenState(
        ticketId = "t1",
        ticket = ROWS[0].copy(
            unread = false, summaryText = "The customer's parcel arrived with a crushed corner; they want a replacement.",
            readByCount = 1, readByRecent = listOf(TicketReader("u2", "Lin Park", "2026-11-29T09:30:00Z")),
            assignee = TicketPerson("u1", "Ada Lovelace"), categoryName = "Shipping",
        ),
        messages = listOf(
            TicketMessage(
                id = "m1", ticketId = "t1", kind = "inbound", fromName = "Ada Customer", fromEmail = "ada@example.com",
                textBody = "Hello, my parcel arrived damaged. Photos attached.", sentAt = "2026-11-29T09:12:00Z", senderAuth = "none",
                attachments = listOf(TicketAttachment("f1", "box.jpg", "image/jpeg", 245_000)),
            ),
            TicketMessage(id = "n1", ticketId = "t1", kind = "note", authorName = "Lin Park", textBody = "Checked with the carrier, claim opened.", createdAt = "2026-11-29T09:40:00Z", createdBy = "u2"),
            TicketMessage(
                id = "m2", ticketId = "t1", kind = "outbound", authorName = "Ada Lovelace's agent", approverName = "Ada Lovelace",
                toEmails = kotlinx.serialization.json.JsonArray(listOf(kotlinx.serialization.json.JsonPrimitive("ada@example.com"))),
                textBody = "We are sorry about this. A replacement leaves today.", sentAt = "2026-11-29T09:55:00Z",
            ),
        ),
        loading = false,
        permissions = ALL,
    )
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class TicketsScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(
                            LocalNow provides TicketSamples.NOW,
                            LocalToday provides java.time.LocalDate.of(2026, 11, 29),
                            LocalZone provides ZoneOffset.UTC,
                        ) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p4t_${name}_${variant.id}.png")
    }

    @Test
    fun inbox() = shot("inbox", TicketTags.INBOX) { TicketsInboxScreen(TicketSamples.INBOX, offline = false, actions = TicketsInboxActions()) }

    @Test
    fun inboxFailed() = shot("inboxFailed", TicketTags.FAILED) {
        TicketsInboxScreen(TicketsInboxState(loading = false, failed = true, permissions = TicketSamples.ALL), offline = true, actions = TicketsInboxActions())
    }

    @Test
    fun inboxEmpty() = shot("inboxEmpty", TicketTags.EMPTY) {
        TicketsInboxScreen(TicketsInboxState(rows = emptyList(), loading = false, permissions = TicketSamples.ALL), offline = false, actions = TicketsInboxActions())
    }

    @Test
    fun ticket() = shot("ticket", TicketTags.TICKET) { TicketScreen(TicketSamples.DETAIL, offline = false, actions = TicketActions(), myUserId = "u1") }

    @Test
    fun ticketGone() = shot("ticketGone", TicketTags.TICKET_GONE) {
        TicketScreen(TicketScreenState("t9", loading = false, gone = true), offline = false, actions = TicketActions())
    }
}
