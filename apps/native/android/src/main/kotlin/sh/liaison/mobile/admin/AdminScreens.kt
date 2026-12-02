// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.admin

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import sh.liaison.core.admin.AccountsTo
import sh.liaison.core.admin.AdminSection
import sh.liaison.core.admin.Capabilities
import sh.liaison.core.admin.DimensionGrantRow
import sh.liaison.core.admin.EffectiveScope
import sh.liaison.core.admin.ImportPlaceholder
import sh.liaison.core.admin.InviteDraft
import sh.liaison.core.admin.UserStatus
import sh.liaison.core.admin.UsersView
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetRoleDataMembersItemStatus
import sh.liaison.core.contract.ListAdminUsersDataItem
import sh.liaison.core.contract.ListRolesDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/** Test tags of the admin screens. */
object AdminTags {
    const val INDEX = "admin.index"
    const val YOU_ROW = "you.admin"
    fun section(id: String) = "admin.section.$id"
    const val PEOPLE = "admin.people"
    const val PEOPLE_SEARCH = "admin.people.search"
    const val VIEW_PEOPLE = "admin.people.view.people"
    const val VIEW_IMPORTED = "admin.people.view.imported"
    const val LOAD_MORE = "admin.loadMore"
    const val INVITE_BUTTON = "admin.invite.open"
    fun person(id: String) = "admin.person.$id"
    const val INVITE = "admin.invite"
    const val INVITE_EMAIL = "admin.invite.email"
    const val INVITE_SEND = "admin.invite.send"
    const val INVITE_PROBLEM = "admin.invite.problem"
    fun inviteRole(id: String) = "admin.invite.role.$id"
    const val PERSON = "admin.personPage"
    fun personRole(id: String) = "admin.person.role.$id"
    fun personScope(scope: String) = "admin.person.scope.$scope"
    fun dimension(key: String) = "admin.dimension.$key"
    fun hiddenApp(app: String) = "admin.hidden.$app"
    const val RENAME = "admin.person.rename"
    const val DEACTIVATE = "admin.person.deactivate"
    const val REACTIVATE = "admin.person.reactivate"
    const val LINK = "admin.person.link"
    const val CONFIRM = "admin.confirm"
    const val RENAME_SAVE = "admin.person.rename.save"
    const val CAPABILITY_SEARCH = "admin.capability.search"
    fun memberRemove(id: String) = "admin.member.$id.remove"
    const val NEW_ROLE_DESCRIPTION = "admin.newRole.description"
    const val NEW_ROLE_CREATE = "admin.newRole.create"
    const val VIEW_EXISTING = "admin.invite.viewExisting"
    const val DIMENSION_SAVE = "admin.dimension.save"
    fun dimensionValue(v: String) = "admin.dimension.value.$v"
    fun orgField(name: String) = "admin.org.field.$name"
    fun range(days: Int) = "admin.usage.range.$days"
    fun typeFilter(type: String) = "admin.usage.type.$type"
    const val RETRY = "admin.retry"
    const val AI_MODELS = "admin.usage.aiModels"
    fun transform(id: String) = "admin.newImport.transform.$id"
    const val IMPORT_LABEL = "admin.newImport.label"
    const val IMPORT_PLACEHOLDERS = "admin.newImport.placeholders"
    fun ruleEdit(id: String) = "admin.rule.$id.edit"
    fun ruleField(name: String) = "admin.rule.field.$name"
    const val RULE_CANCEL = "admin.rule.cancel"
    const val CONFIRM_CANCEL = "admin.confirm.cancel"
    const val ACCOUNTS = "admin.accounts"
    fun accountsTo(id: String) = "admin.accounts.$id"
    const val ACCOUNTS_NOBODY = "admin.accounts.nobody"
    const val MERGE = "admin.merge"
    const val ROLES = "admin.roles"
    fun role(id: String) = "admin.role.$id"
    const val NEW_ROLE_BUTTON = "admin.roles.new"
    const val NEW_ROLE = "admin.newRole"
    const val NEW_ROLE_NAME = "admin.newRole.name"
    const val ROLE = "admin.rolePage"
    fun capability(scope: String) = "admin.capability.$scope"
    fun member(id: String) = "admin.member.$id"
    const val DELETE_ROLE = "admin.role.delete"
    const val FAILED = "admin.failed"
    const val LOADING = "admin.loading"
    const val ORG = "admin.org"
    const val ORG_SAVE = "admin.org.save"
    const val EXPORT_START = "admin.export.start"
    fun export(id: String) = "admin.export.$id"
    fun exportDownload(id: String) = "admin.export.$id.download"
    fun importRun(id: String) = "admin.import.$id"
    fun importUndo(id: String) = "admin.import.$id.undo"
    const val NEW_IMPORT_BUTTON = "admin.import.new"
    const val NEW_IMPORT = "admin.newImport"
    const val IMPORT_PICK = "admin.newImport.pick"
    const val IMPORT_PREVIEW = "admin.newImport.preview"
    const val IMPORT_START = "admin.newImport.start"
    const val USAGE = "admin.usage"
    const val CREDITS = "admin.usage.credits"
    fun transaction(id: String) = "admin.usage.txn.$id"
    const val SYSTEM = "admin.system"
    const val RELEASE_NOTES = "admin.system.releaseNotes"
    const val UPDATE_CHECKS = "admin.system.updateChecks"
    const val TEMPLATES = "admin.templates"
    fun template(id: String) = "admin.template.$id"
    const val TEMPLATE = "admin.templatePage"
    const val PREVIEW = "admin.template.preview"
    const val ARCHIVE = "admin.template.archive"
    const val EDIT_ON_WEB = "admin.editOnWeb"
    const val ADD_RULE = "admin.rule.add"
    fun rule(id: String) = "admin.rule.$id"
    fun ruleDelete(id: String) = "admin.rule.$id.delete"
    const val RULE_FORM = "admin.rule.form"
    const val RULE_SAVE = "admin.rule.save"
}

// ---- chrome ---------------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AdminScaffold(
    title: String,
    testTag: String,
    offline: Boolean,
    stale: Boolean,
    onBack: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    Scaffold(
        modifier = Modifier.testTag(testTag),
        topBar = {
            TopAppBar(
                title = { Text(title) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) { Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back)) }
                },
                actions = actions,
            )
        },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline || stale) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            Box(Modifier.weight(1f)) { content() }
        }
    }
}

/** A read that failed: never an empty state (checklist 10). */
@Composable
internal fun ProblemView(problem: Problem, onRetry: () -> Unit, notFound: Int = R.string.native_admin_loadFailed) {
    when (problem) {
        Problem.NO_ACCESS -> ErrorState(stringResource(R.string.native_admin_noRight), testTag = AdminTags.FAILED)
        Problem.GONE -> ErrorState(stringResource(notFound), testTag = AdminTags.FAILED)
        Problem.OFFLINE -> ErrorState(stringResource(R.string.native_admin_offlineRead), onRetry = onRetry, testTag = AdminTags.FAILED)
        Problem.FAILED -> ErrorState(stringResource(R.string.native_admin_loadFailed), onRetry = onRetry, testTag = AdminTags.FAILED)
    }
}

/** What a read shows: its value, else its failure, else the loading line. */
@Composable
internal fun <T> Loaded(load: Load<T>, onRetry: () -> Unit, notFound: Int = R.string.native_admin_loadFailed, content: @Composable (T) -> Unit) {
    val v = load.value
    when {
        v != null -> content(v)
        load.failed != null -> ProblemView(load.failed, onRetry, notFound)
        else -> Text(stringResource(R.string.kernel_loading), Modifier.padding(16.dp).testTag(AdminTags.LOADING), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The one trivial confirm of a destructive action, naming its target (P5 item 15). */
@Composable
internal fun ConfirmDialog(title: String, body: String?, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = body?.let { { Text(it) } },
        confirmButton = {
            TextButton(onClick = { onDismiss(); onConfirm() }, modifier = Modifier.testTag(AdminTags.CONFIRM)) { Text(confirm) }
        },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.testTag(AdminTags.CONFIRM_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
    )
}

@Composable
internal fun Muted(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier.padding(horizontal = 16.dp, vertical = 4.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** A labelled on/off row: the whole row toggles (one touch target), as the kit's switches do. */
@Composable
internal fun ToggleRow(title: String, checked: Boolean, testTag: String, supporting: String? = null, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp).toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = 16.dp, vertical = 8.dp).testTag(testTag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            supporting?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

/** The "Edit on desktop or web" row of a part the phones only read (D22). */
@Composable
internal fun EditOnWebRow(onOpenWeb: () -> Unit) {
    ListRow(stringResource(R.string.native_admin_editOnWeb), supporting = stringResource(R.string.native_admin_editOnWebHint), onClick = onOpenWeb, testTag = AdminTags.EDIT_ON_WEB)
}

// ---- index ----------------------------------------------------------------------------------

@Composable
internal fun sectionTitle(section: AdminSection): String = stringResource(
    when (section) {
        AdminSection.USAGE -> R.string.kernel_nav_section_usage
        AdminSection.ORG -> R.string.kernel_nav_section_org
        AdminSection.DOCUMENTS -> R.string.kernel_nav_section_documents
        AdminSection.USERS -> R.string.kernel_nav_section_users
        AdminSection.ROLES -> R.string.kernel_nav_section_roles
        AdminSection.SYSTEM -> R.string.kernel_nav_section_system
    },
)

/** You > Workspace: the admin sections this person's scopes open, web order. */
@Composable
fun AdminIndexScreen(sections: List<AdminSection>, offline: Boolean, onBack: () -> Unit, onOpen: (AdminSection) -> Unit) {
    AdminScaffold(stringResource(R.string.native_admin_title), AdminTags.INDEX, offline, false, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            for (s in sections) ListRow(sectionTitle(s), onClick = { onOpen(s) }, testTag = AdminTags.section(s.id))
        }
    }
}

// ---- people ---------------------------------------------------------------------------------

class PeopleActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onView: (UsersView) -> Unit,
    val onQuery: (String) -> Unit,
    val onLoadMore: () -> Unit,
    val onOpen: (String) -> Unit,
    val onInvite: () -> Unit,
)

@Composable
internal fun statusText(status: UserStatus): String = stringResource(
    when (status) {
        UserStatus.ACTIVE -> R.string.kernel_settingsUi_userStatus_active
        UserStatus.SUSPENDED -> R.string.kernel_settingsUi_userStatus_suspended
        UserStatus.DEACTIVATED -> R.string.kernel_settingsUi_userStatus_deactivated
        UserStatus.IMPORTED -> R.string.kernel_settingsUi_userStatus_imported
    },
)

/** Settings > Users: People / Imported, searchable, paged to the last person with Load more. */
@Composable
fun PeopleScreen(state: PeopleState, offline: Boolean, actions: PeopleActions) {
    AdminScaffold(
        stringResource(R.string.kernel_nav_section_users), AdminTags.PEOPLE, offline, state.page.stale, actions.onBack,
        actions = { TextButton(onClick = actions.onInvite, enabled = !offline, modifier = Modifier.testTag(AdminTags.INVITE_BUTTON)) { Text(stringResource(R.string.kernel_settingsUi_inviteUser)) } },
    ) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "views") {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(state.view == UsersView.PEOPLE, { actions.onView(UsersView.PEOPLE) }, { Text(stringResource(R.string.kernel_settingsUi_usersViewPeople)) }, Modifier.testTag(AdminTags.VIEW_PEOPLE))
                    FilterChip(
                        state.view == UsersView.IMPORTED, { actions.onView(UsersView.IMPORTED) },
                        { Text(stringResource(R.string.kernel_settingsUi_usersViewImported, (state.importedCount ?: 0L).toInt())) }, Modifier.testTag(AdminTags.VIEW_IMPORTED),
                    )
                }
            }
            if (state.view == UsersView.IMPORTED) item(key = "explainer") { Muted(stringResource(R.string.kernel_settingsUi_importedUsersExplainer)) }
            item(key = "search") {
                OutlinedTextField(
                    state.query, actions.onQuery, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(AdminTags.PEOPLE_SEARCH),
                    label = { Text(stringResource(R.string.native_admin_searchPeople)) }, singleLine = true,
                )
            }
            val page = state.page.value
            if (page == null) {
                item(key = "state") { Loaded(state.page, actions.onRetry) {} }
            } else {
                val rows = page.matching(state.query)
                if (rows.isEmpty() && !page.hasMore) item(key = "empty") { EmptyState(stringResource(R.string.native_admin_noPeople)) }
                items(rows, key = { it.id }) { row -> PersonRow(row) { actions.onOpen(row.id) } }
                if (page.hasMore) {
                    item(key = "more") {
                        Column(Modifier.fillMaxWidth().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Muted(stringResource(R.string.native_admin_loadedOf, page.rows.size.toString(), page.total.toString()))
                            SecondaryButton(stringResource(R.string.kernel_usage_loadMore), actions.onLoadMore, enabled = !state.loadingMore && !offline, testTag = AdminTags.LOAD_MORE)
                        }
                    }
                }
                if (state.page.failed != null) item(key = "failed") { ProblemView(state.page.failed, actions.onRetry) }
            }
        }
    }
}

@Composable
private fun PersonRow(row: ListAdminUsersDataItem, onClick: () -> Unit) {
    val status = UserStatus.of(row.status, row.email)
    ListRow(
        row.name.ifEmpty { row.email },
        supporting = listOfNotNull(row.email, row.roles.joinToString(", ") { it.name }.ifEmpty { null }).joinToString(" · "),
        meta = statusText(status),
        onClick = onClick,
        testTag = AdminTags.person(row.id),
    )
}

// ---- invite ---------------------------------------------------------------------------------

/** Invite user: a full-height screen (email, role), keyed send. */
@Composable
fun InviteScreen(state: InviteState, offline: Boolean, onBack: () -> Unit, onEdit: (InviteDraft) -> Unit, onSend: () -> Unit, onViewExisting: (String) -> Unit, onRetry: () -> Unit) {
    AdminScaffold(stringResource(R.string.kernel_settingsUi_inviteUser), AdminTags.INVITE, offline, false, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Muted(stringResource(R.string.kernel_settingsUi_sendAnInvitationEmailToAdd), Modifier.padding(top = 8.dp))
            OutlinedTextField(
                state.draft.email, { onEdit(state.draft.copy(email = it)) },
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(AdminTags.INVITE_EMAIL),
                label = { Text(stringResource(R.string.kernel_settingsUi_emailAddress)) }, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            )
            SectionHeader(stringResource(R.string.kernel_role))
            Loaded(state.roles, onRetry) { roles ->
                Column {
                    for (r in roles) {
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { onEdit(state.draft.copy(roleId = r.id)) }.padding(horizontal = 16.dp).testTag(AdminTags.inviteRole(r.id)),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = state.draft.roleId == r.id, onClick = null)
                            Text(r.name, Modifier.padding(start = 12.dp))
                        }
                    }
                }
            }
            Muted(stringResource(R.string.kernel_settingsUi_youCanTAssignARole))
            when (val p = state.problem) {
                null -> {}
                is InviteProblemView.Key -> ProblemLine(stringResource(p.res))
                is InviteProblemView.Server -> ProblemLine(p.message)
                is InviteProblemView.Exists -> {
                    ProblemLine(p.message)
                    p.userId?.let { id -> TextButton(onClick = { onViewExisting(id) }, Modifier.padding(horizontal = 8.dp).testTag(AdminTags.VIEW_EXISTING)) { Text(stringResource(R.string.kernel_settingsUi_viewExistingUser)) } }
                }
            }
            PrimaryButton(
                stringResource(R.string.kernel_settingsUi_sendInvitation), onSend,
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp), enabled = !state.sending && !offline, testTag = AdminTags.INVITE_SEND,
            )
        }
    }
}

@Composable
internal fun ProblemLine(text: String) {
    Text(text, Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(AdminTags.INVITE_PROBLEM), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
}

// ---- one person -----------------------------------------------------------------------------

class PersonActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onRename: (String) -> Unit,
    val onRole: (String, Boolean) -> Unit,
    val onScope: (String, Boolean) -> Unit,
    val onDimension: (String, List<String>) -> Unit,
    val onHidden: (String, Boolean) -> Unit,
    val onDeactivate: (AccountsTo?) -> Unit,
    val onDismissQuestion: () -> Unit,
    val onReactivate: () -> Unit,
    val onStartMerge: () -> Unit,
    val onMergeTarget: (String, String) -> Unit,
    val onConfirmMerge: () -> Unit,
    val onCancelMerge: () -> Unit,
)

/**
 * A person (charter settings:kernel:users): identity, roles, what they can do (direct
 * toggles, inherited lines), dimension grants, hidden apps, then Deactivate or Reactivate
 * at the bottom behind one confirm naming them. An import placeholder offers Link to a
 * person instead. [people] are the candidates for the deactivation's question and the link.
 */
@Composable
fun PersonScreen(state: PersonState, people: List<ListAdminUsersDataItem>, offline: Boolean, actions: PersonActions) {
    val user = state.person.value
    AdminScaffold(user?.name?.ifEmpty { null } ?: stringResource(R.string.kernel_nav_section_users), AdminTags.PERSON, offline, state.person.stale, actions.onBack) {
        Loaded(state.person, actions.onRetry, notFound = R.string.kernel_settingsUi_userNotFound) { u -> PersonBody(u, state, people, offline, actions) }
    }
}

@Composable
private fun PersonBody(u: GetAdminUserData, state: PersonState, people: List<ListAdminUsersDataItem>, offline: Boolean, actions: PersonActions) {
    val placeholder = ImportPlaceholder.isPlaceholder(u.email)
    val deactivated = u.status == GetRoleDataMembersItemStatus.DEACTIVATED
    var confirm by rememberSaveable { mutableStateOf<String?>(null) }
    var editingDimension by rememberSaveable { mutableStateOf<String?>(null) }
    var name by rememberSaveable(u.id, u.name) { mutableStateOf(u.name) }
    val writable = !offline
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "identity") {
            SectionHeader(stringResource(R.string.kernel_settingsUi_identity))
            if (deactivated && !placeholder) Muted(stringResource(R.string.native_admin_deactivatedBanner))
            if (placeholder) Muted(stringResource(R.string.kernel_settingsUi_importedUserCannotBeReactivated))
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(name, { name = it }, Modifier.weight(1f).testTag(AdminTags.RENAME), label = { Text(stringResource(R.string.kernel_name)) }, singleLine = true, enabled = writable)
                TextButton(onClick = { actions.onRename(name) }, enabled = writable && name.isNotBlank() && name.trim() != u.name, modifier = Modifier.testTag(AdminTags.RENAME_SAVE)) { Text(stringResource(R.string.kernel_common_save)) }
            }
            Muted(u.email)
        }
        item(key = "roles") {
            SectionHeader(stringResource(R.string.kernel_roles))
            Muted(stringResource(R.string.kernel_settingsUi_clickARoleToGrantOr))
        }
        items(state.roles, key = { "role-${it.id}" }) { r ->
            val held = u.roles.any { it.id == r.id }
            ToggleRow(r.name, state.wishes["role|${r.id}"] ?: held, AdminTags.personRole(r.id), r.description, enabled = writable && !placeholder) { actions.onRole(r.id, it) }
        }
        item(key = "scopes") { SectionHeader(stringResource(R.string.kernel_settingsUi_whatCanThisUserDo)) }
        items(EffectiveScope.of(u), key = { "scope-${it.scope}" }) { s ->
            val inherited = when {
                s.everyMember -> stringResource(R.string.native_admin_everyMember)
                s.viaRoles.isNotEmpty() -> stringResource(R.string.native_admin_inheritedVia, s.viaRoles.joinToString(", "))
                else -> null
            }
            ToggleRow(s.scope, state.wishes["scope|${s.scope}"] ?: s.direct, AdminTags.personScope(s.scope), inherited, enabled = writable && !placeholder) { actions.onScope(s.scope, it) }
        }
        if (state.dimensions.isNotEmpty()) {
            item(key = "dims") {
                SectionHeader(stringResource(R.string.kernel_settingsUi_whichTeamsAndSensitivityLevels))
                Muted(stringResource(R.string.native_admin_dimensionsIntro, u.name))
            }
            items(DimensionGrantRow.ofUser(u, state.dimensions), key = { "dim-${it.key}" }) { d ->
                DimensionRow(d, writable && !placeholder) { editingDimension = d.key }
            }
        }
        state.hiddenApps?.let { hidden ->
            if (state.apps.isNotEmpty()) {
                item(key = "hidden") {
                    SectionHeader(stringResource(R.string.kernel_sidebarSettings_title))
                    Muted(stringResource(R.string.kernel_sidebarSettings_adminIntro, u.name))
                }
                items(state.apps, key = { "app-$it" }) { app ->
                    ToggleRow(app, app !in hidden, AdminTags.hiddenApp(app), enabled = writable) { shown -> actions.onHidden(app, !shown) }
                }
            }
        }
        item(key = "danger") {
            HorizontalDivider(Modifier.padding(vertical = 12.dp))
            val self = state.selfId == u.id
            when {
                placeholder -> SecondaryButton(stringResource(R.string.native_admin_linkToPerson), actions.onStartMerge, Modifier.padding(16.dp), enabled = writable, testTag = AdminTags.LINK)
                deactivated -> SecondaryButton(stringResource(R.string.kernel_settingsUi_reactivate), { confirm = "reactivate" }, Modifier.padding(16.dp), enabled = writable, testTag = AdminTags.REACTIVATE)
                !self -> SecondaryButton(stringResource(R.string.kernel_settingsUi_deactivateUser), { confirm = "deactivate" }, Modifier.padding(16.dp), enabled = writable && !state.busy, testTag = AdminTags.DEACTIVATE)
            }
        }
    }
    when (confirm) {
        "deactivate" -> ConfirmDialog(
            stringResource(R.string.native_admin_deactivateTitle, u.name.ifEmpty { u.email }), stringResource(R.string.native_admin_deactivateBody),
            stringResource(R.string.kernel_settingsUi_deactivate), { actions.onDeactivate(null) }, { confirm = null },
        )
        "reactivate" -> ConfirmDialog(
            stringResource(R.string.native_admin_reactivateTitle, u.name.ifEmpty { u.email }), null,
            stringResource(R.string.kernel_settingsUi_reactivate), actions.onReactivate, { confirm = null },
        )
    }
    state.accountsQuestion?.let { q -> AccountsSheet(u, q.companies, q.deals, people.filter { it.id != u.id && it.status == GetRoleDataMembersItemStatus.ACTIVE && !ImportPlaceholder.isPlaceholder(it.email) }, actions) }
    state.merge?.let { m -> MergeSheet(u, m, people.filter { it.id != u.id && it.status == GetRoleDataMembersItemStatus.ACTIVE && !ImportPlaceholder.isPlaceholder(it.email) }, actions) }
    editingDimension?.let { key ->
        DimensionGrantRow.ofUser(u, state.dimensions).firstOrNull { it.key == key }?.let { row ->
            DimensionSheet(row, onDone = { values -> editingDimension = null; actions.onDimension(key, values) }, onDismiss = { editingDimension = null })
        }
    }
}

@Composable
internal fun DimensionRow(d: DimensionGrantRow, writable: Boolean, onEdit: () -> Unit) {
    val inherited = d.inherited.joinToString("; ") { (role, values) -> "$role: ${values.joinToString(", ")}" }
    ListRow(
        d.label,
        supporting = listOf(d.direct.joinToString(", ").ifEmpty { stringResource(R.string.native_admin_none) }, inherited).filter { it.isNotEmpty() }.joinToString(" · "),
        onClick = if (writable && d.choices != null) onEdit else null,
        testTag = AdminTags.dimension(d.key),
    )
}

/** The values of one dimension granted directly: ticks over the catalog's values, saved as one set. */
@Composable
internal fun DimensionSheet(row: DimensionGrantRow, onDone: (List<String>) -> Unit, onDismiss: () -> Unit) {
    var picked by rememberSaveable(row.key) { mutableStateOf(row.direct) }
    LiaisonBottomSheet(onDismissRequest = onDismiss) {
        Text(row.label, Modifier.padding(16.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        for (v in row.choices.orEmpty()) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(v in picked, role = Role.Checkbox) { on -> picked = if (on) picked + v else picked - v }.padding(horizontal = 16.dp).testTag(AdminTags.dimensionValue(v)),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(v in picked, null)
                Text(v, Modifier.padding(start = 12.dp))
            }
        }
        PrimaryButton(stringResource(R.string.kernel_common_save), { onDone(row.choices.orEmpty().filter { it in picked }) }, Modifier.fillMaxWidth().padding(16.dp), testTag = AdminTags.DIMENSION_SAVE)
    }
}

@Composable
private fun AccountsSheet(u: GetAdminUserData, companies: Int, deals: Int, people: List<ListAdminUsersDataItem>, actions: PersonActions) {
    LiaisonBottomSheet(onDismissRequest = actions.onDismissQuestion, modifier = Modifier.testTag(AdminTags.ACCOUNTS)) {
        Text(stringResource(R.string.native_admin_accountsQuestion, u.name.ifEmpty { u.email }), Modifier.padding(16.dp), style = MaterialTheme.typography.titleMedium)
        Muted(stringResource(R.string.kernel_settingsUi_accountsToGiveTo))
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
            items(people, key = { it.id }) { p -> ListRow(p.name, supporting = p.email, onClick = { actions.onDeactivate(AccountsTo.Person(p.id)) }, testTag = AdminTags.accountsTo(p.id)) }
        }
        TextButton(onClick = { actions.onDeactivate(AccountsTo.Nobody) }, Modifier.padding(8.dp).testTag(AdminTags.ACCOUNTS_NOBODY)) { Text(stringResource(R.string.kernel_settingsUi_accountsToNobody)) }
    }
}

@Composable
private fun MergeSheet(u: GetAdminUserData, m: MergeState, people: List<ListAdminUsersDataItem>, actions: PersonActions) {
    LiaisonBottomSheet(onDismissRequest = actions.onCancelMerge, modifier = Modifier.testTag(AdminTags.MERGE)) {
        Text(stringResource(R.string.kernel_settingsUi_mergeImportedTitle, u.name), Modifier.padding(16.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
        Muted(stringResource(R.string.kernel_settingsUi_mergeImportedDescription))
        if (m.targetId == null) {
            SectionHeader(stringResource(R.string.kernel_settingsUi_mergeImportedPickPerson))
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
                items(people, key = { it.id }) { p -> ListRow(p.name, supporting = p.email, onClick = { actions.onMergeTarget(p.id, p.name) }, testTag = AdminTags.accountsTo(p.id)) }
            }
        } else {
            val c = m.preview?.counts
            if (c == null) {
                Muted(stringResource(R.string.kernel_settingsUi_mergeImportedLoading))
            } else {
                Muted(
                    stringResource(
                        R.string.kernel_settingsUi_mergeImportedPreview,
                        c.messagesAuthored.toString(), c.messagesMentioning.toString(), c.reactionsMoved.toString(), c.filesMoved.toString(), m.targetName.orEmpty(), c.threadsCreated.toString(),
                    ),
                )
            }
            PrimaryButton(stringResource(R.string.kernel_settingsUi_mergeImportedConfirm), actions.onConfirmMerge, Modifier.fillMaxWidth().padding(16.dp), enabled = c != null, testTag = AdminTags.CONFIRM)
        }
    }
}

// ---- roles ----------------------------------------------------------------------------------

@Composable
fun RolesScreen(state: Load<List<ListRolesDataItem>>, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onOpen: (String) -> Unit, onNew: () -> Unit) {
    AdminScaffold(
        stringResource(R.string.kernel_nav_section_roles), AdminTags.ROLES, offline, state.stale, onBack,
        actions = { TextButton(onClick = onNew, enabled = !offline, modifier = Modifier.testTag(AdminTags.NEW_ROLE_BUTTON)) { Text(stringResource(R.string.native_admin_newRole)) } },
    ) {
        Loaded(state, onRetry) { roles ->
            if (roles.isEmpty()) {
                EmptyState(stringResource(R.string.kernel_settingsUi_noRolesDefinedYet))
            } else {
                LazyColumn(Modifier.fillMaxSize()) {
                    items(roles, key = { it.id }) { r ->
                        ListRow(r.name, supporting = r.description, meta = membersText(r.memberCount.toInt()), onClick = { onOpen(r.id) }, testTag = AdminTags.role(r.id))
                    }
                }
            }
        }
    }
}

@Composable
internal fun membersText(n: Int): String = when (n) {
    0 -> stringResource(R.string.kernel_settingsUi_noOneHasThisRole)
    1 -> stringResource(R.string.kernel_settingsUi_roleMembersOne)
    else -> stringResource(R.string.kernel_settingsUi_roleMembersMany, n)
}

@Composable
fun NewRoleScreen(state: NewRoleState, offline: Boolean, onBack: () -> Unit, onEdit: (String, String) -> Unit, onCreate: () -> Unit) {
    AdminScaffold(stringResource(R.string.native_admin_newRole), AdminTags.NEW_ROLE, offline, false, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            Muted(stringResource(R.string.kernel_settingsUi_aPermissionPresetTickTheCapabilities), Modifier.padding(top = 8.dp))
            OutlinedTextField(
                state.name, { onEdit(it, state.description) }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(AdminTags.NEW_ROLE_NAME),
                label = { Text(stringResource(R.string.kernel_name)) }, singleLine = true, isError = state.missingName,
            )
            if (state.missingName) ProblemLine(stringResource(R.string.native_admin_nameRequired))
            OutlinedTextField(state.description, { onEdit(state.name, it) }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(AdminTags.NEW_ROLE_DESCRIPTION), label = { Text(stringResource(R.string.kernel_description)) })
            PrimaryButton(stringResource(R.string.kernel_common_create), onCreate, Modifier.fillMaxWidth().padding(16.dp), enabled = !state.sending && !offline, testTag = AdminTags.NEW_ROLE_CREATE)
        }
    }
}

class RoleActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onQuery: (String) -> Unit,
    val onScope: (String, Boolean) -> Unit,
    val onDimension: (String, List<String>) -> Unit,
    val onRemoveMember: (String) -> Unit,
    val onOpenMember: (String) -> Unit,
    val onDelete: () -> Unit,
)

/** A role: capabilities grouped by app as on the web (toggles end in the last choice), dimension grants, members, Delete. */
@Composable
fun RoleScreen(state: RoleState, offline: Boolean, actions: RoleActions) {
    val role = state.role.value
    var confirm by rememberSaveable { mutableStateOf<String?>(null) }
    var editingDimension by rememberSaveable { mutableStateOf<String?>(null) }
    AdminScaffold(role?.name ?: stringResource(R.string.kernel_nav_section_roles), AdminTags.ROLE, offline, state.role.stale, actions.onBack) {
        Loaded(state.role, actions.onRetry, notFound = R.string.kernel_settingsUi_roleNotFound) { r ->
            val granted = r.scopes.map { it.scope }.toSet()
            val groups = Capabilities.filter(Capabilities.groups(state.catalog), state.query)
            val writable = !offline
            LazyColumn(Modifier.fillMaxSize()) {
                item(key = "intro") {
                    r.description?.let { Muted(it, Modifier.padding(top = 8.dp)) }
                    Muted(stringResource(R.string.kernel_settingsUi_aPermissionPresetTickTheCapabilities))
                    OutlinedTextField(state.query, actions.onQuery, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(AdminTags.CAPABILITY_SEARCH), label = { Text(stringResource(R.string.kernel_searchPermissions)) }, singleLine = true)
                }
                for (g in groups) {
                    item(key = "g-${g.app}") {
                        SectionHeader(g.app + "  " + stringResource(R.string.native_admin_grantedOf, g.grantedCount(granted), g.total))
                    }
                    g.wildcard?.let { w ->
                        item(key = "s-${w.scope}") {
                            ToggleRow(stringResource(R.string.kernel_capabilities_fullAppAccess, g.app), state.wishes[w.scope] ?: (w.scope in granted), AdminTags.capability(w.scope), w.description, writable) { actions.onScope(w.scope, it) }
                        }
                    }
                    items(g.scopes, key = { "s-${it.scope}" }) { s ->
                        ToggleRow(s.scope, state.wishes[s.scope] ?: (s.scope in granted), AdminTags.capability(s.scope), s.description, writable) { actions.onScope(s.scope, it) }
                    }
                }
                if (state.dimensions.isNotEmpty()) {
                    item(key = "dims") { SectionHeader(stringResource(R.string.kernel_settingsUi_whichTeamsAndSensitivityLevels)) }
                    items(DimensionGrantRow.ofRole(r.dimensionGrants.associate { it.dimensionKey to it.values }, state.dimensions), key = { "d-${it.key}" }) { d ->
                        DimensionRow(d, writable) { editingDimension = d.key }
                    }
                }
                item(key = "members") {
                    SectionHeader(stringResource(R.string.kernel_members))
                    Muted(membersText(r.members.size))
                }
                items(r.members, key = { "m-${it.id}" }) { m ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { ListRow(m.name, supporting = m.email, onClick = { actions.onOpenMember(m.id) }, testTag = AdminTags.member(m.id)) }
                        TextButton(onClick = { confirm = "member:${m.id}" }, enabled = writable, modifier = Modifier.testTag(AdminTags.memberRemove(m.id))) { Text(stringResource(R.string.native_admin_remove)) }
                    }
                }
                item(key = "delete") {
                    HorizontalDivider(Modifier.padding(vertical = 12.dp))
                    SecondaryButton(stringResource(R.string.kernel_settingsUi_deleteRole), { confirm = "delete" }, Modifier.padding(16.dp), enabled = writable && !state.busy, testTag = AdminTags.DELETE_ROLE)
                }
            }
            when {
                confirm == "delete" -> ConfirmDialog(
                    stringResource(R.string.native_admin_deleteRoleTitle, r.name), stringResource(R.string.kernel_settingsUi_thisActionCannotBeUndonePermissions),
                    stringResource(R.string.kernel_settingsUi_deleteRole), actions.onDelete, { confirm = null },
                )
                confirm?.startsWith("member:") == true -> {
                    val id = confirm!!.removePrefix("member:")
                    val who = r.members.firstOrNull { it.id == id }?.name.orEmpty()
                    ConfirmDialog(stringResource(R.string.native_admin_removeMemberTitle, who, r.name), null, stringResource(R.string.native_admin_remove), { actions.onRemoveMember(id) }, { confirm = null })
                }
            }
            editingDimension?.let { key ->
                DimensionGrantRow.ofRole(r.dimensionGrants.associate { it.dimensionKey to it.values }, state.dimensions).firstOrNull { it.key == key }?.let { row ->
                    DimensionSheet(row, onDone = { values -> editingDimension = null; actions.onDimension(key, values) }, onDismiss = { editingDimension = null })
                }
            }
        }
    }
}

/** Section of [content] rows below a header (scrollable page helper). */
@Composable
internal fun ColumnScope.Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    SectionHeader(title)
    content()
}
