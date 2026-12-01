// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.tickets.TicketInbox
import sh.liaison.core.tickets.TicketWrite
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.ui.PageScaffold

/**
 * "New ticket", a pushed screen: subject, the customer's address and name, the first
 * message, the inbox. One create at a time with one request key: a retry after a lost
 * answer never makes a second ticket. A gated create reads "Submitted for approval.".
 */
@Composable
fun NewTicketScreen(
    inboxes: List<TicketInbox>,
    offline: Boolean,
    create: suspend (subject: String, email: String, name: String, message: String, inboxId: String?, key: String) -> TicketWrite,
    onCreated: (ticketId: String?) -> Unit,
    onBack: () -> Unit,
) {
    var subject by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    var message by rememberSaveable { mutableStateOf("") }
    var inbox by rememberSaveable { mutableStateOf(inboxes.firstOrNull { it.isDefaultForCreate }?.id) }
    var sending by rememberSaveable { mutableStateOf(false) }
    var notice by rememberSaveable { mutableStateOf<TicketNotice?>(null) }
    // Kept from the first press until an answer arrives, per content: Create pressed again
    // after a lost answer reuses it (never a second ticket); after an answer (created,
    // submitted for approval, refused) the next press is a new request.
    val keys = remember { RequestKeys() }
    val scope = rememberCoroutineScope()
    PageScaffold(title = stringResource(R.string.tickets_newTicket), onBack = onBack, testTag = "tickets.newTicket") {
        OutlinedTextField(subject, { subject = it }, label = { Text(stringResource(R.string.tickets_subject)) }, modifier = Modifier.fillMaxWidth().testTag("tickets.newTicket.subject"))
        OutlinedTextField(email, { email = it }, label = { Text(stringResource(R.string.tickets_contactEmail)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("tickets.newTicket.email"))
        OutlinedTextField(name, { name = it }, label = { Text(stringResource(R.string.tickets_contactName)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("tickets.newTicket.name"))
        OutlinedTextField(message, { message = it }, label = { Text(stringResource(R.string.tickets_message)) }, modifier = Modifier.fillMaxWidth().heightIn(min = 140.dp).testTag("tickets.newTicket.message"))
        if (inboxes.size > 1) {
            Text(stringResource(R.string.tickets_inbox))
            for (i in inboxes) FilterChip(inbox == i.id, { inbox = i.id }, { Text(i.name) }, modifier = Modifier.testTag("tickets.newTicket.inbox.${i.id}"))
        }
        notice?.let { Notice(it, { notice = null }, "tickets.newTicket.notice") }
        PrimaryButton(stringResource(R.string.native_tickets_create), {
            if (offline) {
                notice = TicketNotice.OFFLINE
                return@PrimaryButton
            }
            if (sending) return@PrimaryButton
            sending = true
            val fields = listOf(subject.trim(), email.trim(), name.trim(), message.trim(), inbox.orEmpty())
            val key = keys.key(CREATE, fields.joinToString("\u0000"))
            scope.launch {
                try {
                    val r = create(fields[0], fields[1], fields[2], fields[3], inbox, key)
                    keys.answered(CREATE)
                    when (r) {
                        is TicketWrite.Done -> onCreated(((r.data as? JsonObject)?.get("ticketId") as? JsonPrimitive)?.contentOrNull)
                        is TicketWrite.Pending -> notice = TicketNotice.PENDING
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiError) {
                    keys.failed(CREATE, e)
                    notice = TicketNotice.FAILED
                } finally {
                    sending = false
                }
            }
        }, enabled = subject.isNotBlank() && !sending, testTag = "tickets.newTicket.create")
    }
}

private const val CREATE = "create"
