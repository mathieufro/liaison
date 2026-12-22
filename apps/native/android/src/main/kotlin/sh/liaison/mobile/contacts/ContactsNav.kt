// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.contacts

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.compose.runtime.key
import sh.liaison.mobile.ui.ListDetail
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import java.net.URLEncoder
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.sharing.ShareResource
import sh.liaison.core.sharing.SharingClient
import sh.liaison.mobile.shared.ShareSheet
import sh.liaison.mobile.shared.ShareSheetActions
import sh.liaison.mobile.shared.ShareSheetModel
import sh.liaison.core.sign.SignFlow
import sh.liaison.core.sign.SignState
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.shell.ThreadRoute
import sh.liaison.mobile.sign.SignActions
import sh.liaison.mobile.sign.SignScreen
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.threads.DownloadedFile

@Serializable data object ContactsRoute

@Serializable data class ContactRoute(val contactId: String)

@Serializable data class EditContactRoute(val contactId: String)

@Serializable data class MergeContactRoute(val contactId: String)

@Serializable data object CompaniesRoute

@Serializable data class CompanyRoute(val companyId: String, val section: Int = 0)

@Serializable data object NewCompanyRoute

@Serializable data class MergeCompanyRoute(val companyId: String)

/** The member's own Read and sign of one request (Home, a push, `/sign/<id>`). */
@Serializable data class SignRoute(val actionId: String)

/** A web detail target of a bundled app: the P6 container's, a calm placeholder until then. */
@Serializable data class DetailTargetRoute(val app: String, val entity: String, val entityId: String, val orderId: String? = null)

/** The scopes the screens read to show an action (the server decides every call). */
private object Scopes {
    const val CONTACTS_WRITE = "kernel:contacts:write"
    const val COMPANIES_READ = "kernel:companies:read"
    const val COMPANIES_WRITE = "kernel:companies:write"
    const val PORTAL_ADMIN = "kernel:portal:admin"
    const val PORTAL_LOGS = "kernel:portal:logs"
}

/** The contacts, companies, Read and sign and detail-target routes. */
fun NavGraphBuilder.contactsGraph(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean) {
    composable<ContactsRoute> { ContactsPane(nav, workspace, offline, selected = null) }
    composable<ContactRoute> { e -> ContactsPane(nav, workspace, offline, selected = e.toRoute<ContactRoute>().contactId) }
    composable<EditContactRoute> { e ->
        val route = e.toRoute<EditContactRoute>()
        val scope = rememberCoroutineScope()
        val model = remember(route.contactId) { ContactDetailModel(route.contactId, workspace.connection, scope, Dispatchers.IO, workspace.contacts::isOffline) }
        val state by model.state.collectAsStateWithLifecycle()
        LaunchedEffect(model) { model.open() }
        val contact = state.contact
        if (contact != null) {
            EditContactScreen(contact, offline(), state.busy, onBack = { nav.popBackStack() }) { name, phone, company ->
                model.updateIdentity(name, phone, company) { nav.popBackStack() }
            }
        }
    }
    composable<MergeContactRoute> { e ->
        val route = e.toRoute<MergeContactRoute>()
        val scope = rememberCoroutineScope()
        val model = remember(route.contactId) { ContactDetailModel(route.contactId, workspace.connection, scope, Dispatchers.IO, workspace.contacts::isOffline) }
        val state by model.state.collectAsStateWithLifecycle()
        LaunchedEffect(model) { model.open() }
        val contact = state.contact
        if (contact != null) {
            MergeContactScreen(
                target = contact,
                offline = offline(),
                busy = state.busy,
                search = model::mergeCandidates,
                load = model::contact,
                onBack = { nav.popBackStack() },
                onConfirm = { sourceId -> model.merge(sourceId, null) { nav.popBackStack() } },
            )
        }
    }
    composable<CompaniesRoute> { CompaniesPane(nav, workspace, offline, selected = null) }
    composable<NewCompanyRoute> {
        val model = workspace.contacts
        NewCompanyScreen(offline(), onBack = { nav.popBackStack() }) { name, domain ->
            val id = model.createCompany(name, domain)
            if (id != null) {
                nav.popBackStack()
                nav.navigate(CompanyRoute(id))
            }
            id != null
        }
    }
    composable<MergeCompanyRoute> { e ->
        val route = e.toRoute<MergeCompanyRoute>()
        val scope = rememberCoroutineScope()
        val model = remember(route.companyId) { CompanyDetailModel(route.companyId, workspace.connection, scope, Dispatchers.IO, workspace.contacts::isOffline) }
        val state by model.state.collectAsStateWithLifecycle()
        val toasts = remember { SnackbarHostState() }
        LaunchedEffect(model) { model.open(portalAdmin = false, portalLogs = false) }
        CompanyNotices(model, toasts)
        val company = state.company
        if (company != null) {
            MergeCompanyScreen(
                company = company,
                offline = offline(),
                busy = state.busy,
                search = model::mergeCandidates,
                onBack = { nav.popBackStack() },
                onConfirm = { keep ->
                    model.mergeInto(keep) {
                        nav.navigate(CompanyRoute(keep.id)) { popUpTo<CompaniesRoute>() }
                    }
                },
            )
        }
    }
    composable<CompanyRoute> { e -> e.toRoute<CompanyRoute>().let { r -> CompaniesPane(nav, workspace, offline, selected = r.companyId, section = r.section) } }
    composable<SignRoute> { e ->
        val route = e.toRoute<SignRoute>()
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        val isOffline = workspace.contacts::isOffline
        val flow = remember(route.actionId) {
            SignFlow(
                actionId = route.actionId,
                myLink = { id -> workspace.connection.api.getMyClientActionLink(id).token },
                step = { r, body -> workspace.connection.api.clientActionStep(r, body) },
                online = { !isOffline() },
                lang = Locale.getDefault().language,
            )
        }
        val state by flow.state.collectAsStateWithLifecycle()
        var asked by remember { mutableStateOf(false) }
        val off = offline()
        LaunchedEffect(off) { workspace.contacts.offline = off }
        LaunchedEffect(flow) { flow.start() }
        androidx.compose.runtime.DisposableEffect(flow) { onDispose { flow.close() } }
        SignScreen(
            state = state,
            offline = off,
            frameAsked = asked,
            actions = SignActions(
                onBack = { nav.popBackStack() },
                onRetry = { scope.launch { flow.start() } },
                onReachedEnd = { scope.launch { flow.reachedEnd() } },
                onReadAsText = { scope.launch { flow.readAsText() } },
                onRetryDocument = { scope.launch { flow.loadDocument() } },
                onDownload = {
                    scope.launch {
                        val bytes = flow.documentBytes(null) ?: return@launch
                        val ref = (state as? SignState.Open)?.page?.ref ?: "document"
                        val userId = workspace.connection.sessionScope.value?.userId ?: return@launch
                        // In the signed-in user's own attachments folder: deleted with the session.
                        val target = AttachmentStore.of(context).target(workspace.server.origin, userId, "sign-$ref", "document-$ref.pdf")
                        AttachmentFiles.open(context, target, DownloadedFile(target.name, "application/pdf", bytes))
                    }
                },
                onContinue = { scope.launch { flow.continueToIdentity() } },
                onResend = { scope.launch { flow.sendCode() } },
                onVerify = { code, name, capacity -> scope.launch { flow.verify(code, name, capacity) } },
                onDecide = { typedName, phrase -> scope.launch { flow.decide(decline = false, typedName = typedName, typedPhrase = phrase, reason = null) } },
                onDecline = { reason -> scope.launch { flow.decide(decline = true, typedName = null, typedPhrase = null, reason = reason) } },
                onFrameAction = { frame -> scope.launch { asked = flow.requestFor(frame) } },
                pageBytes = { n -> flow.documentBytes(n) },
            ),
        )
    }
    composable<DetailTargetRoute> { e ->
        val route = e.toRoute<DetailTargetRoute>()
        fun part(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")
        // A refund's id segment is `<orderId>:<id>`, each half encoded (web DetailTab).
        val id = route.orderId?.let { part(it) + ":" + part(route.entityId) } ?: part(route.entityId)
        val path = "/detail/${part(route.app)}/${part(route.entity)}/$id"
        // An add-on's entity opens in its detail view in the container (T6.3); anything else on the web.
        sh.liaison.mobile.apphost.AddOnViewHost(workspace, nav, offline(), webPath = path, fallbackTag = ContactsTags.DETAIL_TARGET) { dir ->
            dir.detail(route.app, route.entity, route.entityId, route.orderId)
        }
    }
}

@Composable
private fun Notices(notices: kotlinx.coroutines.flow.SharedFlow<ContactsNotice>, toasts: SnackbarHostState) {
    val res = LocalContext.current.resources
    LaunchedEffect(notices) {
        notices.collect { n ->
            toasts.showSnackbar(
                when (n) {
                    ContactsNotice.Offline -> res.getString(R.string.native_contacts_offlineRefused)
                    ContactsNotice.Failed -> res.getString(R.string.native_contacts_actionFailed)
                    ContactsNotice.GroupCreateFailed -> res.getString(R.string.contacts_groups_createFailed)
                    is ContactsNotice.AddedToGroup -> res.getString(R.string.contacts_groups_addedTo, n.group)
                },
            )
        }
    }
}

@Composable
private fun CompanyNotices(model: CompanyDetailModel, toasts: SnackbarHostState) {
    val res = LocalContext.current.resources
    LaunchedEffect(model) {
        model.notices.collect { n ->
            toasts.showSnackbar(
                when (n) {
                    CompanyNotice.Offline -> res.getString(R.string.native_contacts_offlineRefused)
                    CompanyNotice.Failed -> res.getString(R.string.native_contacts_actionFailed)
                    is CompanyNotice.PersonAdded -> res.getString(R.string.contacts_companies_addPersonDone, n.name, n.company)
                    is CompanyNotice.Portal -> res.getString(portalLineRes(n.line.key), *n.line.args.toTypedArray())
                    is CompanyNotice.Merged -> res.getString(R.string.contacts_companies_mergeDone, n.source, n.target)
                    CompanyNotice.MergeFailed -> res.getString(R.string.contacts_companies_mergeFailed)
                    CompanyNotice.MergePending -> res.getString(R.string.native_appSettings_pending)
                    CompanyNotice.NotSameFailed -> res.getString(R.string.contacts_companies_notSameFailed)
                },
            )
        }
    }
}

/** The contacts and the open contact: side by side on wide windows, one at a time on phones. */
@Composable
private fun ContactsPane(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, selected: String?) {
    ListDetail(
        selected = selected,
        list = { ContactsListHost(nav, workspace, offline, onOpen = { id -> nav.navigate(ContactRoute(id)) { if (selected != null) popUpTo<ContactsRoute>() } }) },
        detail = { listBeside -> key(selected) { ContactHost(nav, workspace, selected!!, offline, showBack = !listBeside) } },
    )
}

/** The companies and the open company: side by side on wide windows, one at a time on phones. */
@Composable
private fun CompaniesPane(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, selected: String?, section: Int = 0) {
    ListDetail(
        selected = selected,
        list = { CompaniesListHost(nav, workspace, offline, onOpen = { id -> nav.navigate(CompanyRoute(id)) { if (selected != null) popUpTo<CompaniesRoute>() } }) },
        detail = { listBeside -> key(selected) { CompanyHost(nav, workspace, selected!!, section, offline, showBack = !listBeside) } },
    )
}

@Composable
private fun ContactsListHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, onOpen: (String) -> Unit) {
    // People / Companies: a scope of this screen, not a screen of its own.
    var scope by rememberSaveable { mutableStateOf(ContactsScope.People) }
    if (scope == ContactsScope.Companies) {
        CompaniesListHost(nav, workspace, offline, onOpen = { id -> nav.navigate(CompanyRoute(id)) }, onPeople = { scope = ContactsScope.People })
        return
    }
    val model = workspace.contacts
    val state by model.list.collectAsStateWithLifecycle()
    val groups by model.groups.collectAsStateWithLifecycle()
    val scopes by model.scopes.collectAsStateWithLifecycle()
    val toasts = remember { SnackbarHostState() }
    val off = offline()
    LaunchedEffect(off) { model.offline = off }
    LaunchedEffect(Unit) { model.open() }
    Notices(model.notices, toasts)
    ContactListScreen(
        state = state,
        groups = groups,
        showCompanies = sh.liaison.core.auth.TokenScopes.granted(Scopes.COMPANIES_READ, scopes),
        offline = off,
        toasts = toasts,
        actions = ContactListActions(
            onBack = { nav.popBackStack() },
            onSearch = model::search,
            onAll = model::setAll,
            onGroupFilter = model::filterGroup,
            onOpen = onOpen,
            onCompanies = { scope = ContactsScope.Companies },
            onRefresh = model::refresh,
            onLoadMore = model::loadMore,
            onAddToGroup = { ids, g, name, done -> model.addToGroup(ids, g, name, done) },
        ),
    )
}

@Composable
private fun ContactHost(nav: NavController, workspace: WorkspaceModel, contactId: String, offline: () -> Boolean, showBack: Boolean) {
    val scope = rememberCoroutineScope()
    val contacts = workspace.contacts
    val model = remember(contactId) { ContactDetailModel(contactId, workspace.connection, scope, Dispatchers.IO, contacts::isOffline) }
    val state by model.state.collectAsStateWithLifecycle()
    val groups by contacts.groups.collectAsStateWithLifecycle()
    val toasts = remember { SnackbarHostState() }
    var groupSheet by remember { mutableStateOf(false) }
    var sharing by remember { mutableStateOf(false) }
    val discussionFailed = stringResource(R.string.contacts_discussionUnavailable)
    LaunchedEffect(model) { model.open() }
    LaunchedEffect(model) { workspace.realtime.collectLatest { s -> s?.events?.collect(model::onRealtime) } }
    LaunchedEffect(state.gone) { if (state.gone) nav.popBackStack() }
    Notices(model.notices, toasts)
    Notices(contacts.notices, toasts)
    ContactDetailScreen(
        state = state,
        offline = offline(),
        canWrite = contacts.can(Scopes.CONTACTS_WRITE),
        toasts = toasts,
        actions = ContactDetailActions(
            onBack = ({ nav.popBackStack(); Unit }).takeIf { showBack },
            onRetry = { model.retry() },
            onEdit = { nav.navigate(EditContactRoute(contactId)) },
            onMerge = { nav.navigate(MergeContactRoute(contactId)) },
            onDiscussion = {
                scope.launch {
                    val thread = model.discussion()
                    if (thread != null) nav.navigate(ThreadRoute(thread)) else toasts.showSnackbar(discussionFailed)
                }
            },
            onOpenCompany = { nav.navigate(CompanyRoute(it)) },
            onOlderActivity = { model.loadActivity(older = true) },
            onRetryActivity = { model.loadActivity(older = false) },
            onVerify = model::verifyAddress,
            onStale = model::setAddressStale,
            onArchive = model::archiveAddress,
            onAddToGroup = {
                contacts.loadGroups()
                groupSheet = true
            },
            onShare = { sharing = true },
            onTrust = model::trust,
            onUntrust = model::untrust,
            onDelete = model::delete,
        ),
    )
    if (groupSheet) {
        GroupSheet(
            groups = groups.orEmpty(),
            allowNew = true,
            onDismiss = { groupSheet = false },
            onPick = { g -> groupSheet = false; model.toggleGroup(g.id, g.name) },
            onNew = { name -> groupSheet = false; contacts.addToGroup(listOf(contactId), null, name) { model.retry() } },
            memberOf = state.groups.map { it.id }.toSet(),
        )
    }
    if (sharing) {
        val name = state.contact?.let { contactName(it.name, it.email) }.orEmpty()
        ContactsShare(workspace, ShareResource.CONTACT, contactId, stringResource(R.string.contacts_sharing_title, name), offline) {
            sharing = false
            model.retry()
        }
    }
}

/** Who a contact or company is shared with: the shared share sheet (web ContactShareDialog / CompanyShareDialog). */
@Composable
private fun ContactsShare(workspace: WorkspaceModel, resource: ShareResource, id: String, title: String, offline: () -> Boolean, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    val model = remember(id) { ShareSheetModel(SharingClient(workspace.connection.api), resource, id, scope) }
    LaunchedEffect(model) { model.load() }
    val state by model.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.saved) { if (state.saved) onClose() }
    val profile by workspace.profile.collectAsStateWithLifecycle()
    ShareSheet(
        title,
        model.options,
        state,
        offline(),
        profile?.userId,
        ShareSheetActions(onEdit = model::edit, onDone = { model.save(offline()) }, onCancel = onClose, onRetry = model::load, onCopyLink = null),
        resource,
    )
}

@Composable
private fun CompaniesListHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, onOpen: (String) -> Unit, onPeople: (() -> Unit)? = null) {
    val model = workspace.contacts
    val state by model.companies.collectAsStateWithLifecycle()
    model.scopes.collectAsStateWithLifecycle()
    val toasts = remember { SnackbarHostState() }
    val off = offline()
    LaunchedEffect(off) { model.offline = off }
    LaunchedEffect(Unit) { model.openCompanies() }
    Notices(model.notices, toasts)
    CompanyListScreen(
        state = state,
        canCreate = model.can(Scopes.COMPANIES_WRITE),
        offline = off,
        toasts = toasts,
        actions = CompanyListActions(
            onBack = { nav.popBackStack() },
            onSearch = model::searchCompanies,
            onOpen = onOpen,
            onNew = { nav.navigate(NewCompanyRoute) },
            onRefresh = model::refreshCompanies,
            onLoadMore = model::loadMoreCompanies,
        ),
        onPeople = onPeople,
    )
}

@Composable
private fun CompanyHost(nav: NavController, workspace: WorkspaceModel, companyId: String, section: Int, offline: () -> Boolean, showBack: Boolean) {
    val scope = rememberCoroutineScope()
    val contacts = workspace.contacts
    val model = remember(companyId) { CompanyDetailModel(companyId, workspace.connection, scope, Dispatchers.IO, contacts::isOffline) }
    val state by model.state.collectAsStateWithLifecycle()
    val scopes by contacts.scopes.collectAsStateWithLifecycle()
    val can = CompanyAbilities(
        write = contacts.can(Scopes.COMPANIES_WRITE),
        portalAdmin = contacts.can(Scopes.PORTAL_ADMIN),
        portalLogs = contacts.can(Scopes.PORTAL_LOGS),
    )
    val toasts = remember { SnackbarHostState() }
    val discussionFailed = stringResource(R.string.contacts_companies_discussionUnavailable)
    LaunchedEffect(Unit) { contacts.refreshScopes() }
    LaunchedEffect(model, scopes) { model.open(can.portalAdmin, can.portalLogs) }
    LaunchedEffect(model) { workspace.realtime.collectLatest { s -> s?.events?.collect(model::onRealtime) } }
    LaunchedEffect(state.gone) { if (state.gone) nav.popBackStack() }
    LaunchedEffect(state.mergedInto) { state.mergedInto?.let { kept -> nav.navigate(CompanyRoute(kept)) { popUpTo<CompaniesRoute>() } } }
    var sharing by remember { mutableStateOf(false) }
    CompanyNotices(model, toasts)
    if (sharing) {
        ContactsShare(workspace, ShareResource.COMPANY, companyId, stringResource(R.string.contacts_companies_shareTitle, state.company?.name.orEmpty()), offline) {
            sharing = false
            model.retry()
        }
    }
    CompanyDetailScreen(
        state = state,
        offline = offline(),
        can = can,
        initialSection = section,
        toasts = toasts,
        actions = CompanyDetailActions(
            onBack = ({ nav.popBackStack(); Unit }).takeIf { showBack },
            onRetry = { model.retry() },
            onOpenContact = { nav.navigate(ContactRoute(it)) },
            onDiscussion = {
                scope.launch {
                    val thread = model.discussion()
                    if (thread != null) nav.navigate(ThreadRoute(thread)) else toasts.showSnackbar(discussionFailed)
                }
            },
            onOlderActivity = { model.loadActivity(older = true) },
            onRetryActivity = { model.loadActivity(older = false) },
            onAddPerson = model::addPerson,
            searchPeople = model::peopleCandidates,
            onInvite = model::invite,
            onEndAccess = model::endAccess,
            onResetTotp = model::resetTotp,
            onRequireTotp = model::setRequireTotp,
            onEndPortal = model::endPortal,
            onRestorePortal = model::restorePortal,
            onDelete = model::delete,
            onShare = { sharing = true },
            onMergeWith = { nav.navigate(MergeCompanyRoute(companyId)) },
            onOpenCompany = { nav.navigate(CompanyRoute(it)) },
            onMergeDuplicate = model::startMerge,
            onUndoMerge = model::undoMerge,
            onKeepSeparate = { model.keepSeparate(it) },
            onUndoKeep = { model.keepSeparate(it, undo = true) },
            mergeKeeps = { model.mergePlan()?.second?.name },
        ),
    )
}

/** The string of a Client portal line (core PortalLine keys; values in the English order). */
private fun portalLineRes(key: String): Int = when (key) {
    "portal.staff.invited" -> R.string.portal_staff_invited
    "portal.staff.removed" -> R.string.portal_staff_removed
    "portal.staff.totpReset" -> R.string.portal_staff_totpReset
    "portal.staff.totpRequired" -> R.string.portal_staff_totpRequired
    "portal.staff.totpOptional" -> R.string.portal_staff_totpOptional
    "portal.staff.ended" -> R.string.portal_staff_ended
    "portal.staff.restored" -> R.string.portal_staff_restored
    else -> R.string.portal_staff_failed
}
