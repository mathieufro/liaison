// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.time.ZonedDateTime
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketsClient
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.PrimaryButton

/** A member a ticket can be assigned to. */
data class Assignee(val id: String, val name: String)

/**
 * The people an Assign sheet lists: the server's answer for [query] (empty: everyone), and
 * whether it holds every match ([complete]). The member directory answers at most
 * [MEMBERS_PAGE] people and has no next page, so a larger organization finds the others
 * by name ("Find a person"), never a list silently cut at the first page.
 */
data class Members(val items: List<Assignee> = emptyList(), val complete: Boolean = true, val query: String = "") {
    /** The search field shows when the list is not everyone, or while a search is typed. */
    val searchable: Boolean get() = !complete || query.isNotEmpty()

    companion object {
        /** The member directory's largest answer (`MEMBER_DIRECTORY_MAX_LIMIT`). */
        const val MEMBERS_PAGE: Int = 200

        /** Members matching [query], read with [fetch] (the people, and how many match in all). */
        suspend fun load(query: String?, fetch: suspend (q: String?, limit: Int) -> Pair<List<Assignee>, Long>): Members {
            val q = query?.trim().orEmpty()
            val (items, total) = fetch(q.ifEmpty { null }, MEMBERS_PAGE)
            return Members(items, complete = total <= items.size, query = q)
        }
    }
}

/** "Find a person" above the members of an Assign sheet, when the list is not everyone. */
@Composable
fun MemberSearch(members: Members?, onSearch: (String) -> Unit, tag: String) {
    if (members == null || !members.searchable) return
    var text by rememberSaveable { mutableStateOf(members.query) }
    OutlinedTextField(
        value = text,
        onValueChange = {
            text = it
            onSearch(it)
        },
        singleLine = true,
        label = { Text(stringResource(R.string.native_tickets_findPerson)) },
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("$tag.find"),
    )
}

/** The pages of the More sheet. */
enum class MorePage { MAIN, CUSTOMER, ASSIGN, STATUS, PRIORITY, CATEGORY, TEAM, FOLLOWUP, NUDGE, CONVERT, MERGE, MOVE, CLOSE }

/**
 * What the More sheet does; each call goes to [TicketModel.act], named by the action and its
 * content: the model keeps that action's request key until it has an answer, so pressing it
 * again (the sheet closed on the first press) never sends twice.
 */
class MoreActions(
    val run: (action: String, optimistic: ((Ticket) -> Ticket)?, run: suspend (TicketsClient, String) -> sh.liaison.core.tickets.TicketWrite) -> Unit = { _, _, _ -> },
    val onShare: () -> Unit = {},
    val onLoadPickers: () -> Unit = {},
    val onLoadMailAccounts: () -> Unit = {},
    /** "Find a person" typed on the Assign page. */
    val onSearchMembers: (String) -> Unit = {},
    val onClose: () -> Unit = {},
    /** The ticket leaves this screen (merged away, converted). */
    val onLeft: () -> Unit = {},
)

/**
 * The ticket's More sheet (charter): Customer, Assign, Status, Priority, Category, Team,
 * Follow-up, Share, Send nudge, Convert to Mail, Merge, Move to inbox, Close ticket… or
 * Reopen ticket, each only when the person's scopes allow it. Pickers are pages of the
 * same full-height sheet (never a popup); Close and Nudge are trivial confirms.
 */
@Composable
fun TicketMoreSheet(
    state: TicketScreenState,
    members: Members?,
    myUserId: String?,
    actions: MoreActions,
    start: MorePage = MorePage.MAIN,
) {
    val t = state.ticket ?: return
    val p = state.permissions
    var page by rememberSaveable { mutableStateOf(start) }
    val id = t.id
    fun done(name: String, action: suspend (TicketsClient, String) -> sh.liaison.core.tickets.TicketWrite, optimistic: ((Ticket) -> Ticket)? = null) {
        actions.run("$name:$id", optimistic, action)
        actions.onClose()
    }
    LiaisonBottomSheet(onDismissRequest = actions.onClose, modifier = Modifier.testTag(TicketTags.MORE_SHEET)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(bottom = 24.dp)) {
            when (page) {
                MorePage.MAIN -> {
                    Row(stringResource(R.string.tickets_moreCustomer), "customer") { page = MorePage.CUSTOMER }
                    if (p.write) {
                        Row(stringResource(R.string.kernel_ticketAssign), "assign") { page = MorePage.ASSIGN }
                        Row(stringResource(R.string.native_tickets_status), "status") { page = MorePage.STATUS }
                        Row(stringResource(R.string.tickets_priority), "priority") { page = MorePage.PRIORITY }
                        Row(stringResource(R.string.tickets_category), "category") { actions.onLoadPickers(); page = MorePage.CATEGORY }
                        Row(stringResource(R.string.tickets_team), "team") { actions.onLoadPickers(); page = MorePage.TEAM }
                        Row(stringResource(R.string.tickets_followUp), "followup") { page = MorePage.FOLLOWUP }
                    }
                    Row(stringResource(R.string.native_tickets_shareTicket), "share") { actions.onShare(); actions.onClose() }
                    if (p.reply && !t.isClosed) Row(stringResource(R.string.tickets_sendNudge), "nudge") { page = MorePage.NUDGE }
                    if (p.write) {
                        Row(stringResource(R.string.tickets_convertToMail), "convert") { actions.onLoadMailAccounts(); page = MorePage.CONVERT }
                        Row(stringResource(R.string.tickets_merge), "merge") { page = MorePage.MERGE }
                        Row(stringResource(R.string.tickets_move), "move") { actions.onLoadPickers(); page = MorePage.MOVE }
                    }
                    if (t.isClosed) {
                        if (p.write) Row(stringResource(R.string.tickets_reopenTicket), "reopen") { done("reopen", { c, k -> c.reopen(id, k) }, { it.copy(status = Ticket.STATUS_OPEN, closedReason = null) }) }
                    } else if (p.close) {
                        Row(stringResource(R.string.tickets_closeTicket2), "close") { page = MorePage.CLOSE }
                    }
                }
                MorePage.CUSTOMER -> {
                    Title(stringResource(R.string.tickets_moreCustomer))
                    Info(t.contact?.name ?: t.requester?.name ?: stringResource(R.string.tickets_noContact))
                    (t.contact?.email ?: t.requester?.email ?: t.participantEmail)?.let { Info(it) }
                }
                MorePage.ASSIGN -> {
                    Title(stringResource(R.string.kernel_ticketAssign))
                    if (myUserId != null && t.assignedTo != myUserId) {
                        Row(stringResource(R.string.kernel_ticketAssignToMe), "assign.me") { done("assign|$myUserId", { c, k -> c.assign(id, myUserId, k) }, { it.copy(assignedTo = myUserId) }) }
                    }
                    if (t.assignedTo != null) Row(stringResource(R.string.kernel_ticketUnassign), "assign.none") { done("assign|", { c, k -> c.assign(id, null, k) }, { it.copy(assignedTo = null, assignee = null, assigneeName = null) }) }
                    MemberSearch(members, actions.onSearchMembers, TicketTags.more("assign"))
                    for (m in members?.items.orEmpty().filter { it.id != myUserId }) {
                        Row(m.name, "assign.${m.id}") { done("assign|${m.id}", { c, k -> c.assign(id, m.id, k) }, { it.copy(assignedTo = m.id, assignee = sh.liaison.core.tickets.TicketPerson(m.id, m.name)) }) }
                    }
                }
                MorePage.STATUS -> {
                    Title(stringResource(R.string.native_tickets_status))
                    for (s in Ticket.STATUSES.filter { it != Ticket.STATUS_CLOSED }) {
                        Choice(statusLabel(s), t.status == s, "status.$s") { done("status|$s", { c, k -> c.setStatus(id, s, k) }, { it.copy(status = s) }) }
                    }
                }
                MorePage.PRIORITY -> {
                    Title(stringResource(R.string.tickets_priority))
                    for (pr in Ticket.PRIORITIES) Choice(priorityLabel(pr), t.priority == pr, "priority.$pr") { done("priority|$pr", { c, k -> c.setPriority(id, pr, k) }, { it.copy(priority = pr) }) }
                }
                MorePage.CATEGORY -> {
                    Title(stringResource(R.string.tickets_category))
                    Choice(stringResource(R.string.tickets_noCategory), t.categoryId == null, "category.none") { done("category|", { c, k -> c.setCategory(id, null, k) }, { it.copy(categoryId = null, categoryName = null, category = null) }) }
                    val cats = state.categories.orEmpty()
                    fun depth(c: sh.liaison.core.tickets.TicketCategory): Int {
                        var d = 0
                        var parent = c.parentId
                        while (parent != null && d < 6) {
                            d++
                            parent = cats.firstOrNull { it.id == parent }?.parentId
                        }
                        return d
                    }
                    for (c in treeOrder(cats)) {
                        Choice("  ".repeat(depth(c)) + c.name, t.categoryId == c.id, "category.${c.id}") {
                            done("category|${c.id}", { cl, k -> cl.setCategory(id, c.id, k) }, { it.copy(categoryId = c.id, categoryName = c.name, category = sh.liaison.core.tickets.TicketCategoryRef(c.id, c.name)) })
                        }
                    }
                }
                MorePage.TEAM -> {
                    Title(stringResource(R.string.tickets_team))
                    Choice(stringResource(R.string.kernel_ticketsUnassigned), t.team == null, "team.none") { done("team|", { c, k -> c.setTeam(id, null, k) }, { it.copy(team = null) }) }
                    for (team in state.teams.orEmpty()) Choice(team.team, t.team == team.team, "team.${team.team}") { done("team|${team.team}", { c, k -> c.setTeam(id, team.team, k) }, { it.copy(team = team.team) }) }
                }
                MorePage.FOLLOWUP -> {
                    Title(stringResource(R.string.tickets_followUp))
                    val now = ZonedDateTime.now()
                    Row(stringResource(R.string.tickets_followupTomorrow), "followup.tomorrow") { done("followup|1d", { c, k -> c.setFollowup(id, at(now.plusDays(1)), k) }) }
                    Row(stringResource(R.string.tickets_followupIn3Days), "followup.3days") { done("followup|3d", { c, k -> c.setFollowup(id, at(now.plusDays(3)), k) }) }
                    Row(stringResource(R.string.tickets_followupNextWeek), "followup.week") { done("followup|1w", { c, k -> c.setFollowup(id, at(now.plusWeeks(1)), k) }) }
                    if (t.followupAt != null) Row(stringResource(R.string.tickets_clearFollowUp), "followup.clear") { done("followup|clear", { c, k -> c.clearFollowup(id, k) }) }
                }
                MorePage.NUDGE -> {
                    val default = stringResource(R.string.tickets_nudgeDefaultMessage)
                    var text by rememberSaveable { mutableStateOf(default) }
                    Title(stringResource(R.string.tickets_nudgeCustomer))
                    Field(text, { text = it }, "nudge.text")
                    Action(stringResource(R.string.tickets_sendNudge), "nudge.send", text.isNotBlank()) { done("nudge|$text", { c, k -> c.nudge(id, text, k) }) }
                }
                MorePage.CONVERT -> {
                    val accounts = state.mailAccounts
                    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
                    var note by rememberSaveable { mutableStateOf("") }
                    Title(stringResource(R.string.tickets_convertToMail))
                    if (accounts != null && accounts.isEmpty()) Info(stringResource(R.string.native_tickets_noMailAccount))
                    if (!accounts.isNullOrEmpty()) {
                        Info(stringResource(R.string.native_tickets_convertFrom))
                        val selected = chosen ?: accounts.first().id
                        for (a in accounts) Choice(a.emailAddress ?: a.displayName ?: "", selected == a.id, "convert.${a.id}") { chosen = a.id }
                        Field(note, { note = it }, "convert.note", stringResource(R.string.tickets_optionalNote))
                        Action(stringResource(R.string.tickets_convert), "convert.go", true) {
                            actions.run("convert:$id|$selected|$note", null) { c, k -> c.convertToMail(id, selected, k, note) }
                            actions.onClose()
                        }
                    }
                }
                MorePage.MERGE -> {
                    var target by rememberSaveable { mutableStateOf("") }
                    Title(stringResource(R.string.tickets_mergeTickets))
                    Info(stringResource(R.string.native_tickets_mergeHint))
                    Field(target, { target = it }, "merge.target", stringResource(R.string.tickets_targetTicketId))
                    Action(stringResource(R.string.tickets_merge), "merge.go", target.isNotBlank() && target.trim().removePrefix("#") != t.handle) {
                        val into = target.trim().removePrefix("#")
                        actions.run("merge:$id|$into", null) { c, k -> c.mergeInto(id, into, k) }
                        actions.onClose()
                    }
                }
                MorePage.MOVE -> {
                    Title(stringResource(R.string.tickets_chooseInbox))
                    val inboxes = state.inboxes
                    if (inboxes != null && inboxes.isEmpty()) Info(stringResource(R.string.tickets_noInboxesAvailable))
                    for (inbox in inboxes.orEmpty()) Choice(inbox.name, t.sourceInboxId == inbox.id, "move.${inbox.id}") { done("move|${inbox.id}", { c, k -> c.moveToInbox(id, inbox.id, k) }, { it.copy(sourceInboxId = inbox.id) }) }
                }
                MorePage.CLOSE -> {
                    var reason by rememberSaveable { mutableStateOf("resolved") }
                    var reply by rememberSaveable { mutableStateOf("") }
                    Title(stringResource(R.string.tickets_closeTicket2))
                    Info(stringResource(R.string.tickets_reason))
                    for (r in Ticket.CLOSE_REASONS) Choice(closeReasonLabel(r), reason == r, "close.$r") { reason = r }
                    if (p.reply) Field(reply, { reply = it }, "close.reply", stringResource(R.string.tickets_finalReplyOptional))
                    Action(stringResource(R.string.kernel_ticketClose), "close.go", true) {
                        done("close|$reason|${reply.takeIf { p.reply }.orEmpty()}", { c, k -> c.close(id, reason, k, reply.takeIf { p.reply }) }, { it.copy(status = Ticket.STATUS_CLOSED, closedReason = reason) })
                    }
                }
            }
        }
    }
}

/** Categories parent first, children under their parent, in sort order. */
fun treeOrder(cats: List<sh.liaison.core.tickets.TicketCategory>): List<sh.liaison.core.tickets.TicketCategory> {
    val byParent = cats.groupBy { it.parentId?.takeIf { p -> cats.any { c -> c.id == p } } }
    val out = mutableListOf<sh.liaison.core.tickets.TicketCategory>()
    fun walk(parent: String?, depth: Int) {
        if (depth > 6) return
        for (c in byParent[parent].orEmpty().sortedWith(compareBy({ it.sortOrder }, { it.name }))) {
            out += c
            walk(c.id, depth + 1)
        }
    }
    walk(null, 0)
    return out
}

/** A follow-up time: 09:00 local on that day, as an ISO instant. */
private fun at(day: ZonedDateTime): String = day.withHour(9).withMinute(0).withSecond(0).withNano(0).toInstant().toString()

@Composable
private fun Title(text: String) = Text(text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(16.dp))

@Composable
private fun Info(text: String) = Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))

@Composable
private fun Row(label: String, id: String, onClick: () -> Unit) {
    ListItem(headlineContent = { Text(label) }, modifier = Modifier.fillMaxWidth().testTag(TicketTags.more(id)).clickable(onClick = onClick))
    HorizontalDivider()
}

@Composable
private fun Choice(label: String, selected: Boolean, id: String, onClick: () -> Unit) {
    ListItem(
        headlineContent = { Text(label) },
        leadingContent = { RadioButton(selected = selected, onClick = null) },
        modifier = Modifier.fillMaxWidth().testTag(TicketTags.more(id)).clickable(onClick = onClick),
    )
}

@Composable
private fun Field(value: String, onChange: (String) -> Unit, id: String, label: String? = null) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = label?.let { { Text(it) } },
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 4.dp).testTag(TicketTags.more(id)),
    )
}

@Composable
private fun Action(label: String, id: String, enabled: Boolean, onClick: () -> Unit) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        PrimaryButton(label, onClick, enabled = enabled, testTag = TicketTags.more(id))
    }
}
