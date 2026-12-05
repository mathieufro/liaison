// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.contacts

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import sh.liaison.core.contacts.CompanyDuplicate
import sh.liaison.core.contacts.DuplicateSignal
import sh.liaison.core.contacts.MergeCandidate
import sh.liaison.core.contract.ListCompaniesDataItem
import sh.liaison.core.contract.ListCompaniesDataItemOrgAccess
import sh.liaison.core.contract.ListContactsDataItem
import sh.liaison.core.contract.ListPortalPeopleDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.shell.displayTime
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.P3Icons

data class CompanyListActions(
    val onBack: () -> Unit = {},
    val onSearch: (String) -> Unit = {},
    val onOpen: (String) -> Unit = {},
    val onNew: () -> Unit = {},
    val onRefresh: () -> Unit = {},
    val onLoadMore: () -> Unit = {},
)

/**
 * Companies (charter app-tab:contacts:company-list): "{count} companies, latest activity
 * first", search, New company for people who may write companies, rows with people and
 * deal, paging to the end; a failed load is never the empty state.
 */
@Composable
fun CompanyListScreen(state: CompanyListState, canCreate: Boolean, offline: Boolean, actions: CompanyListActions, toasts: SnackbarHostState? = null) {
    var query by rememberSaveable { mutableStateOf(state.query) }
    val listState = rememberLazyListState()
    val atEnd by remember { derivedStateOf { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index?.let { it >= listState.layoutInfo.totalItemsCount - 5 } == true } }
    LaunchedEffect(atEnd, state.items?.size, state.hasMore) { if (atEnd && state.hasMore) actions.onLoadMore() }
    ContactsPage(
        stringResource(R.string.contacts_companies_title),
        offline,
        ContactsTags.COMPANIES,
        actions.onBack,
        toasts,
        actions = {
            if (canCreate) {
                IconButton(onClick = actions.onNew, modifier = Modifier.testTag(ContactsTags.COMPANIES_NEW)) {
                    Icon(sh.liaison.mobile.designsystem.LiaisonIcons.Add, contentDescription = stringResource(R.string.contacts_companies_newCompany))
                }
            }
        },
    ) {
        OutlinedTextField(
            value = query,
            onValueChange = {
                query = it
                actions.onSearch(it)
            },
            placeholder = { Text(stringResource(R.string.contacts_companies_search)) },
            leadingIcon = { Icon(AppIcons.Search, contentDescription = null) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ContactsTags.COMPANIES_SEARCH),
        )
        val items = state.items
        Box(Modifier.fillMaxSize()) {
            when {
                state.unavailable -> EmptyState(title = stringResource(R.string.contacts_companies_noAccess), body = stringResource(R.string.contacts_companies_noAccessHint), testTag = ContactsTags.COMPANIES_EMPTY)
                items == null && state.failed -> ErrorState(title = stringResource(R.string.contacts_companies_loadError), onRetry = actions.onRefresh, testTag = ContactsTags.COMPANIES_FAILED)
                items == null -> QuietLine(stringResource(R.string.contacts_companies_loading))
                else -> PullToRefreshBox(isRefreshing = state.loading, onRefresh = actions.onRefresh) {
                    LazyColumn(Modifier.fillMaxSize(), state = listState) {
                        if (items.isNotEmpty()) item(key = "count") { QuietLine(pluralStringResource(R.plurals.native_contacts_companiesCount, state.total.toInt(), state.total.toInt()), Modifier.testTag(ContactsTags.COMPANIES_COUNT)) }
                        items(items, key = { it.id }) { c -> CompanyRow(c) { actions.onOpen(c.id) } }
                        if (items.isEmpty()) {
                            item(key = "empty") {
                                if (state.query.isNotBlank()) {
                                    EmptyState(title = stringResource(R.string.contacts_companies_noMatch, state.query.trim()), testTag = ContactsTags.COMPANIES_EMPTY)
                                } else {
                                    EmptyState(title = stringResource(R.string.contacts_companies_emptyTitle), body = stringResource(R.string.contacts_companies_emptyHint), testTag = ContactsTags.COMPANIES_EMPTY)
                                }
                            }
                        }
                        if (state.hasMore) {
                            item(key = "more") {
                                TextButton(onClick = actions.onLoadMore, enabled = !state.loadingMore, modifier = Modifier.padding(horizontal = 8.dp)) {
                                    Text(stringResource(R.string.kernel_nodeSessions_list_loadMore))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CompanyRow(c: ListCompaniesDataItem, onOpen: () -> Unit) {
    val people = pluralStringResource(R.plurals.native_contacts_people, c.peopleCount.toInt(), c.peopleCount.toInt())
    val deal = c.openDeal?.let { d -> d.stage?.let { stringResource(R.string.contacts_companies_dealIn, it) } ?: stringResource(R.string.contacts_companies_openDeal) }
    ListRow(
        title = c.name,
        supporting = listOfNotNull(people, deal).joinToString(" · "),
        overline = if (c.closedAt != null) stringResource(R.string.contacts_companies_relationshipEnded) else null,
        leading = { Avatar(c.name) },
        onClick = onOpen,
        testTag = ContactsTags.companyRow(c.id),
    )
}

/** New company (a pushed screen): name and website domain. */
@Composable
fun NewCompanyScreen(offline: Boolean, onBack: () -> Unit, onCreate: suspend (String, String?) -> Boolean) {
    var name by rememberSaveable { mutableStateOf("") }
    var domain by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var submit by remember { mutableIntStateOf(0) }
    LaunchedEffect(submit) {
        if (submit == 0) return@LaunchedEffect
        busy = true
        if (!onCreate(name, domain)) busy = false
    }
    ContactsPage(stringResource(R.string.contacts_companies_newCompany), offline, ContactsTags.NEW_COMPANY, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
            OutlinedTextField(name, { name = it.take(200) }, label = { Text(stringResource(R.string.contacts_fieldName)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(ContactsTags.NEW_COMPANY_NAME))
            OutlinedTextField(domain, { domain = it.take(300) }, label = { Text(stringResource(R.string.contacts_companies_newCompanyDomain)) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag(ContactsTags.NEW_COMPANY_DOMAIN))
            PrimaryButton(
                stringResource(R.string.contacts_companies_newCompany),
                onClick = { submit++ },
                enabled = name.isNotBlank() && !busy,
                modifier = Modifier.padding(top = 16.dp),
                testTag = ContactsTags.NEW_COMPANY_SAVE,
            )
        }
    }
}

data class CompanyDetailActions(
    val onBack: (() -> Unit)? = {},
    val onRetry: () -> Unit = {},
    val onOpenContact: (String) -> Unit = {},
    val onDiscussion: () -> Unit = {},
    val onOlderActivity: () -> Unit = {},
    val onRetryActivity: () -> Unit = {},
    val onAddPerson: (ListContactsDataItem) -> Unit = {},
    val searchPeople: suspend (String) -> List<ListContactsDataItem> = { emptyList() },
    val onInvite: (String, String) -> Unit = { _, _ -> },
    val onEndAccess: (ListPortalPeopleDataItem) -> Unit = {},
    /** Client portal (web CompanyPortalSection): reset a person's second step, the sign-in rule, end and restore. */
    val onResetTotp: (ListPortalPeopleDataItem) -> Unit = {},
    val onRequireTotp: (Boolean) -> Unit = {},
    val onEndPortal: (String) -> Unit = {},
    val onRestorePortal: () -> Unit = {},
    val onDelete: () -> Unit = {},
    val onShare: () -> Unit = {},
    val onMergeWith: () -> Unit = {},
    val onOpenCompany: (String) -> Unit = {},
    /** The duplicate panel: "Merge into" (held with Undo), "Keep them separate" (with Undo). */
    val onMergeDuplicate: () -> Unit = {},
    val onUndoMerge: () -> Unit = {},
    val onKeepSeparate: (CompanyDuplicate) -> Unit = {},
    val onUndoKeep: (CompanyDuplicate) -> Unit = {},
    /** The company the duplicate merge keeps (this one or the other), for the button's name. */
    val mergeKeeps: () -> String? = { null },
)

/** Who may do what on the company screen, from the token's scopes (the server decides every call). */
data class CompanyAbilities(val write: Boolean = false, val portalAdmin: Boolean = false, val portalLogs: Boolean = false)

/**
 * One company (charter app-tab:contacts:company-detail): on a phone three sections, Overview
 * (visibility, main contact and people, Add person, deals, the client access panel with its
 * scopes), Timeline and Discussion (the P3 thread); More: Delete behind a confirm; "No access".
 */
@Composable
fun CompanyDetailScreen(
    state: CompanyDetailState,
    offline: Boolean,
    can: CompanyAbilities,
    actions: CompanyDetailActions,
    initialSection: Int = 0,
    toasts: SnackbarHostState? = null,
) {
    val c = state.company
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var section by rememberSaveable { mutableIntStateOf(initialSection) }
    ContactsPage(
        title = c?.name ?: stringResource(R.string.contacts_companies_title),
        offline = offline,
        testTag = ContactsTags.COMPANY,
        onBack = actions.onBack,
        toasts = toasts,
        actions = {
            if (c != null) {
                IconButton(onClick = { menu = true }, modifier = Modifier.testTag(ContactsTags.COMPANY_MENU)) {
                    Icon(P3Icons.More, contentDescription = stringResource(R.string.contacts_companies_moreActions))
                }
                LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text(stringResource(R.string.contacts_sharing_share)) }, onClick = { menu = false; actions.onShare() }, modifier = Modifier.testTag(ContactsTags.COMPANY_SHARE))
                    if (can.write) {
                        DropdownMenuItem(text = { Text(stringResource(R.string.contacts_companies_mergeWith)) }, onClick = { menu = false; actions.onMergeWith() }, modifier = Modifier.testTag(ContactsTags.COMPANY_MERGE))
                        DropdownMenuItem(text = { Text(stringResource(R.string.kernel_common_delete)) }, onClick = { menu = false; confirmDelete = true }, modifier = Modifier.testTag(ContactsTags.COMPANY_DELETE))
                    }
                }
            }
        },
    ) {
        when {
            state.noAccess -> EmptyState(title = stringResource(R.string.contacts_companies_noAccess), body = stringResource(R.string.contacts_companies_noAccessHint), testTag = ContactsTags.COMPANY_NO_ACCESS)
            c == null && state.failed -> ErrorState(title = stringResource(R.string.native_shell_loadFailed), onRetry = actions.onRetry, testTag = ContactsTags.COMPANY_FAILED)
            c == null -> QuietLine(stringResource(R.string.contacts_companies_loading))
            else -> Column(Modifier.fillMaxSize()) {
                val tabsLabel = stringResource(R.string.contacts_companies_phoneTabs)
                PrimaryTabRow(selectedTabIndex = section, modifier = Modifier.semantics { contentDescription = tabsLabel }) {
                    Tab(section == 0, { section = 0 }, text = { Text(stringResource(R.string.contacts_companies_phoneOverview)) }, modifier = Modifier.testTag(ContactsTags.COMPANY_TAB_OVERVIEW))
                    Tab(section == 1, { section = 1 }, text = { Text(stringResource(R.string.contacts_companies_phoneTimeline)) }, modifier = Modifier.testTag(ContactsTags.COMPANY_TAB_TIMELINE))
                    Tab(section == 2, { section = 2; actions.onDiscussion() }, text = { Text(stringResource(R.string.contacts_companies_phoneDiscussion)) }, modifier = Modifier.testTag(ContactsTags.COMPANY_TAB_DISCUSSION))
                }
                when (section) {
                    1 -> LazyColumn(Modifier.fillMaxSize()) {
                        activityRows(
                            state.activity,
                            emptyText = { stringResource(R.string.contacts_activity_empty) },
                            onOlder = actions.onOlderActivity,
                            onRetry = actions.onRetryActivity,
                            olderTag = "company.activity.older",
                        )
                    }
                    2 -> Column(Modifier.fillMaxSize()) {
                        QuietLine(stringResource(R.string.contacts_companies_discussionHint, c.name))
                        ListRow(
                            title = stringResource(R.string.contacts_companies_discussion),
                            supporting = stringResource(R.string.contacts_companies_discussionPlaceholder, c.name),
                            leading = { Icon(AppIcons.Chat, contentDescription = null) },
                            onClick = actions.onDiscussion,
                            testTag = "company.discussion",
                        )
                    }
                    else -> CompanyOverview(c, state, can, actions)
                }
            }
        }
    }
    if (confirmDelete) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(c?.name.orEmpty()) },
            confirmButton = { TextButton(onClick = { confirmDelete = false; actions.onDelete() }, modifier = Modifier.testTag(ContactsTags.COMPANY_DELETE_CONFIRM)) { Text(stringResource(R.string.kernel_common_delete)) } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

@Composable
private fun CompanyOverview(c: ListCompaniesDataItem, state: CompanyDetailState, can: CompanyAbilities, actions: CompanyDetailActions) {
    var adding by remember { mutableStateOf(false) }
    var inviting by remember { mutableStateOf(false) }
    var ending by remember { mutableStateOf<ListPortalPeopleDataItem?>(null) }
    var endingAll by remember { mutableStateOf(false) }
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "duplicate") { DuplicatePanel(state, can, actions) }
        item(key = "visibility") {
            val visibility = when {
                c.orgAccess != ListCompaniesDataItemOrgAccess.NONE || c.orgWide == true -> R.string.contacts_companies_visibleToTeam
                c.aclUserIds.isNotEmpty() || c.aclRoleIds.isNotEmpty() -> R.string.contacts_companies_sharedWithSome
                else -> R.string.contacts_companies_onlyYou
            }
            QuietLine(stringResource(visibility))
            if (c.closedAt != null) QuietLine(stringResource(R.string.contacts_companies_relationshipEnded))
        }
        item(key = "addonSlots") { sh.liaison.mobile.apphost.AddOnSlotCards("company_detail", c.id) }
        item(key = "people") {
            SectionTitle(stringResource(R.string.contacts_companies_peopleSection))
            val main = state.mainContact
            if (main != null) {
                val n = contactName(main.name, main.email)
                ListRow(title = n, overline = stringResource(R.string.contacts_companies_mainContact), supporting = main.email, leading = { Avatar(n) }, onClick = { actions.onOpenContact(main.id) }, testTag = "company.mainContact")
            }
            if (c.peopleCount == 0L) {
                QuietLine(stringResource(R.string.contacts_companies_noPeopleNew))
            } else {
                QuietLine(pluralStringResource(R.plurals.native_contacts_people, c.peopleCount.toInt(), c.peopleCount.toInt()))
            }
            if (can.write) {
                TextButton(onClick = { adding = true }, modifier = Modifier.padding(horizontal = 8.dp).testTag(ContactsTags.COMPANY_ADD_PERSON)) { Text(stringResource(R.string.contacts_companies_addPerson)) }
            }
        }
        item(key = "deals") {
            SectionTitle(stringResource(R.string.contacts_companies_deals))
            val deal = c.openDeal
            if (deal == null) {
                QuietLine(stringResource(R.string.contacts_companies_noOpenDeal))
            } else {
                ListRow(title = deal.title, supporting = deal.stage?.let { stringResource(R.string.contacts_companies_dealIn, it) }, testTag = "company.deal")
            }
        }
        if (can.portalAdmin) {
            item(key = "portal.head") { SectionTitle(stringResource(R.string.portal_staff_title), Modifier.testTag(ContactsTags.COMPANY_PORTAL)) }
            val people = state.portal.people
            when {
                c.portalEndedAt != null -> item(key = "portal.ended") {
                    QuietLine(stringResource(R.string.portal_staff_endedState))
                    TextButton(onClick = actions.onRestorePortal, modifier = Modifier.padding(horizontal = 8.dp).testTag(ContactsTags.COMPANY_PORTAL_RESTORE)) {
                        Text(stringResource(R.string.portal_staff_restore))
                    }
                }
                people == null && state.portal.failed -> item(key = "portal.failed") { QuietLine(stringResource(R.string.native_shell_loadFailed)) }
                people == null -> item(key = "portal.loading") { QuietLine(stringResource(R.string.contacts_companies_loading)) }
                else -> {
                    if (people.isEmpty()) item(key = "portal.empty") { QuietLine(stringResource(R.string.portal_staff_empty)) }
                    people.forEach { p ->
                        item(key = "portal.${p.userId}") {
                            Row(Modifier.fillMaxWidth().testTag(ContactsTags.portalPerson(p.userId)), verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.weight(1f)) {
                                    ListRow(
                                        title = p.name,
                                        supporting = p.email,
                                        overline = stringResource(if (p.lastSignInAt != null) R.string.portal_staff_hasSignedIn else R.string.portal_staff_invitedState),
                                    )
                                }
                                if (p.lastSignInAt != null) {
                                    TextButton(onClick = { actions.onResetTotp(p) }, modifier = Modifier.testTag(ContactsTags.portalResetTotp(p.userId))) {
                                        Text(stringResource(R.string.portal_staff_resetTotp))
                                    }
                                }
                                TextButton(onClick = { ending = p }, modifier = Modifier.testTag(ContactsTags.portalEnd(p.userId))) {
                                    Text(stringResource(if (p.lastSignInAt != null) R.string.portal_staff_remove else R.string.portal_staff_cancelInvite))
                                }
                            }
                        }
                    }
                    item(key = "portal.invite") {
                        TextButton(onClick = { inviting = true }, modifier = Modifier.padding(horizontal = 8.dp).testTag(ContactsTags.COMPANY_PORTAL_INVITE)) { Text(stringResource(R.string.portal_staff_invite)) }
                        QuietLine(stringResource(R.string.portal_staff_sameForAll))
                    }
                    state.portal.signInRequired?.let { required ->
                        item(key = "portal.signIn") {
                            SectionTitle(stringResource(R.string.portal_staff_signInOptions))
                            TextButton(onClick = { actions.onRequireTotp(!required) }, modifier = Modifier.padding(horizontal = 8.dp).testTag(ContactsTags.COMPANY_PORTAL_SIGN_IN)) {
                                Text(stringResource(if (required) R.string.portal_staff_optionalTotp else R.string.portal_staff_requireTotp))
                            }
                        }
                    }
                    item(key = "portal.end") {
                        TextButton(onClick = { endingAll = true }, modifier = Modifier.padding(horizontal = 8.dp).testTag(ContactsTags.COMPANY_PORTAL_END)) {
                            Text(stringResource(R.string.portal_staff_end), color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }
            if (can.portalLogs) {
                item(key = "portal.log.head") { SectionTitle(stringResource(R.string.portal_staff_log), Modifier.testTag(ContactsTags.COMPANY_PORTAL_LOG)) }
                val log = state.portal.log
                if (log.isNullOrEmpty()) {
                    item(key = "portal.log.empty") { QuietLine(stringResource(R.string.portal_staff_logEmpty)) }
                } else {
                    log.take(PORTAL_LOG_ROWS).forEach { e ->
                        item(key = "portal.log.${e.id}") {
                            ListRow(
                                title = when (e.action) {
                                    "sign_in" -> stringResource(R.string.portal_staff_logAction_sign_in)
                                    else -> stringResource(R.string.portal_staff_logAction_view)
                                },
                                meta = displayTime(e.at),
                            )
                        }
                    }
                }
            }
        }
        item(key = "agentPrompts") {
            SectionTitle(stringResource(R.string.contacts_companies_askBox, c.name))
            QuietLine(stringResource(R.string.contacts_companies_askFindPeople))
            c.domain?.takeIf { it.isNotBlank() }?.let { QuietLine(stringResource(R.string.contacts_companies_askLinkMail)) }
        }
    }
    if (adding) AddPersonSheet(search = actions.searchPeople, onDismiss = { adding = false }, onPick = { adding = false; actions.onAddPerson(it) })
    if (inviting) InviteSheet(onDismiss = { inviting = false }, onSend = { n, e -> inviting = false; actions.onInvite(n, e) })
    if (endingAll) {
        var reason by remember { mutableStateOf("") }
        LiaisonAlertDialog(
            onDismissRequest = { endingAll = false },
            title = { Text(stringResource(R.string.portal_staff_end)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.portal_staff_endExplain))
                    OutlinedTextField(
                        reason, { reason = it.take(500) },
                        label = { Text(stringResource(R.string.portal_staff_endReason)) },
                        modifier = Modifier.fillMaxWidth().testTag(ContactsTags.COMPANY_PORTAL_END_REASON),
                    )
                }
            },
            confirmButton = { TextButton(onClick = { endingAll = false; actions.onEndPortal(reason) }, modifier = Modifier.testTag(ContactsTags.COMPANY_PORTAL_END_CONFIRM)) { Text(stringResource(R.string.portal_staff_endConfirm)) } },
            dismissButton = { TextButton(onClick = { endingAll = false }) { Text(stringResource(R.string.portal_staff_cancel)) } },
        )
    }
    ending?.let { p ->
        LiaisonAlertDialog(
            onDismissRequest = { ending = null },
            title = { Text(p.name) },
            confirmButton = { TextButton(onClick = { ending = null; actions.onEndAccess(p) }, modifier = Modifier.testTag(ContactsTags.PORTAL_END_CONFIRM)) { Text(stringResource(R.string.portal_staff_remove)) } },
            dismissButton = { TextButton(onClick = { ending = null }) { Text(stringResource(R.string.portal_staff_cancel)) } },
        )
    }
}

private const val PORTAL_LOG_ROWS = 50

@Composable
private fun AddPersonSheet(search: suspend (String) -> List<ListContactsDataItem>, onDismiss: () -> Unit, onPick: (ListContactsDataItem) -> Unit) {
    var query by remember { mutableStateOf("") }
    var found by remember { mutableStateOf<List<ListContactsDataItem>?>(null) }
    LaunchedEffect(query) {
        delay(ContactsModel.SEARCH_DEBOUNCE_MS)
        found = search(query)
    }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("company.addPersonSheet")) {
        SectionTitle(stringResource(R.string.contacts_companies_addPerson))
        OutlinedTextField(query, { query = it.take(200) }, placeholder = { Text(stringResource(R.string.contacts_companies_addPersonSearch)) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp))
        val rows = found
        if (rows != null && rows.isEmpty()) QuietLine(stringResource(R.string.contacts_companies_addPersonNone))
        LazyColumn {
            items(rows.orEmpty(), key = { it.id }) { p ->
                val n = contactName(p.name, p.email)
                ListRow(title = n, supporting = p.email, leading = { Avatar(n) }, onClick = { onPick(p) }, testTag = "company.addPerson.${p.id}")
            }
        }
    }
}

@Composable
private fun InviteSheet(onDismiss: () -> Unit, onSend: (String, String) -> Unit) {
    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(ContactsTags.PORTAL_INVITE_SHEET)) {
        SectionTitle(stringResource(R.string.portal_staff_invite))
        Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(name, { name = it.take(200) }, label = { Text(stringResource(R.string.portal_staff_name)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(email, { email = it.take(320) }, label = { Text(stringResource(R.string.portal_staff_email)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
            PrimaryButton(
                stringResource(R.string.portal_staff_inviteSend),
                onClick = { onSend(name, email) },
                enabled = name.isNotBlank() && email.contains('@'),
                modifier = Modifier.padding(vertical = 16.dp),
                testTag = ContactsTags.PORTAL_INVITE_SEND,
            )
        }
    }
}

/**
 * The duplicate panel (web DuplicatePanel): "Looks like the same company as …", why, the other
 * company's people and deal; Merge into (the established company kept, held a few seconds with
 * Undo) and Keep them separate (with Undo). Without the write scope it only says so.
 */
@Composable
private fun DuplicatePanel(state: CompanyDetailState, can: CompanyAbilities, actions: CompanyDetailActions) {
    val holding = state.holding
    val kept = state.keptApart
    when {
        holding != null -> Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ContactsTags.COMPANY_MERGE_HOLDING), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.contacts_companies_mergeHolding, holding.first.name, holding.second.name), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            TextButton(onClick = actions.onUndoMerge, modifier = Modifier.testTag(ContactsTags.COMPANY_MERGE_UNDO)) { Text(stringResource(R.string.contacts_companies_undo)) }
        }
        kept != null -> Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ContactsTags.COMPANY_KEPT), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.contacts_companies_keptSeparate, kept.name), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            TextButton(onClick = { actions.onUndoKeep(kept) }, modifier = Modifier.testTag(ContactsTags.COMPANY_KEPT_UNDO)) { Text(stringResource(R.string.contacts_companies_undo)) }
        }
        else -> {
            val dup = state.duplicates.firstOrNull() ?: return
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ContactsTags.COMPANY_DUPLICATE)) {
                Text(stringResource(R.string.contacts_companies_duplicateTitle, dup.name), style = MaterialTheme.typography.titleSmall)
                Text(
                    stringResource(
                        when (dup.signal) {
                            DuplicateSignal.SAME_DOMAIN -> R.string.contacts_companies_duplicateSameDomain
                            DuplicateSignal.SAME_NAME -> R.string.contacts_companies_duplicateSameName
                            DuplicateSignal.SAME_NAME_AND_DOMAIN -> R.string.contacts_companies_duplicateBoth
                        },
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                state.duplicateOther?.let { o ->
                    val people = pluralStringResource(R.plurals.native_contacts_people, o.peopleCount.toInt(), o.peopleCount.toInt())
                    val deal = o.openDeal?.title ?: stringResource(R.string.contacts_companies_noOpenDeal)
                    TextButton(onClick = { actions.onOpenCompany(o.id) }, modifier = Modifier.testTag("${ContactsTags.COMPANY_DUPLICATE}.other")) { Text("${o.name}: $people · $deal") }
                }
                if (can.write) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = actions.onMergeDuplicate, enabled = !state.busy, modifier = Modifier.testTag(ContactsTags.COMPANY_DUPLICATE_MERGE)) {
                            Text(stringResource(R.string.contacts_companies_mergeInto, actions.mergeKeeps() ?: dup.name))
                        }
                        TextButton(onClick = { actions.onKeepSeparate(dup) }, enabled = !state.busy, modifier = Modifier.testTag(ContactsTags.COMPANY_DUPLICATE_KEEP)) {
                            Text(stringResource(R.string.contacts_companies_keepSeparate))
                        }
                    }
                }
            }
        }
    }
}

/**
 * "Merge with…" (web MergeStrip), a full screen: search the company to keep, pick it, read what
 * happens (people, deals and discussion move there; this company is deleted), then merge.
 */
@Composable
fun MergeCompanyScreen(
    company: ListCompaniesDataItem,
    offline: Boolean,
    busy: Boolean,
    search: suspend (String) -> List<MergeCandidate>,
    onBack: () -> Unit,
    onConfirm: (MergeCandidate) -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var hits by remember { mutableStateOf<List<MergeCandidate>>(emptyList()) }
    var keep by remember { mutableStateOf<MergeCandidate?>(null) }
    LaunchedEffect(query) {
        delay(250)
        hits = search(query)
    }
    ContactsPage(
        title = stringResource(R.string.contacts_companies_mergeWith),
        offline = offline,
        testTag = ContactsTags.MERGE_COMPANY,
        onBack = { if (keep != null) keep = null else onBack() },
    ) {
        val target = keep
        if (target == null) {
            Column(Modifier.fillMaxSize()) {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    singleLine = true,
                    placeholder = { Text(stringResource(R.string.contacts_companies_mergeSearch)) },
                    modifier = Modifier.fillMaxWidth().padding(16.dp).testTag(ContactsTags.MERGE_COMPANY_SEARCH),
                )
                LazyColumn(Modifier.fillMaxSize()) {
                    items(hits, key = { it.id }) { c ->
                        ListRow(title = c.name, supporting = c.domain, leading = { Avatar(c.name) }, onClick = { keep = c }, testTag = ContactsTags.mergeCompanyHit(c.id))
                    }
                }
            }
        } else {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(stringResource(R.string.contacts_companies_mergeConfirm, company.name, target.name), style = MaterialTheme.typography.bodyLarge)
                PrimaryButton(
                    stringResource(R.string.contacts_companies_mergeInto, target.name),
                    onClick = { onConfirm(target) },
                    enabled = !busy && !offline,
                    testTag = ContactsTags.MERGE_COMPANY_CONFIRM,
                )
                TextButton(onClick = { keep = null }) { Text(stringResource(R.string.kernel_common_cancel)) }
            }
        }
    }
}
