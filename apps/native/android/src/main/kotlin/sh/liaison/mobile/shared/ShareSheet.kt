// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.sharing.DimensionLabel
import sh.liaison.core.sharing.GeneralAccessOption
import sh.liaison.core.sharing.ShareDraft
import sh.liaison.core.sharing.ShareMember
import sh.liaison.core.sharing.ShareOptions
import sh.liaison.core.sharing.ShareResource
import sh.liaison.core.sharing.ShareRole
import sh.liaison.core.sharing.ShareRoleTarget
import sh.liaison.core.sharing.SharingClient
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.SecondaryButton

/** Why the sharing could not be loaded or saved. */
enum class ShareProblem { FORBIDDEN, FAILED, OFFLINE }

data class ShareSheetState(
    val loading: Boolean = true,
    val loadProblem: ShareProblem? = null,
    val draft: ShareDraft? = null,
    val members: List<ShareMember> = emptyList(),
    val roles: List<ShareRoleTarget> = emptyList(),
    val saving: Boolean = false,
    val saveProblem: ShareProblem? = null,
    /** Set once the save went through: the host closes the sheet. */
    val saved: Boolean = false,
)

/**
 * The share sheet's model (web `ShareDialog`): loads the sharing and the people and roles to
 * pick from, edits a [ShareDraft], and saves the whole sharing on Done (one PUT, one at a
 * time). A failed save keeps the sheet and every choice; Done again sends the same sharing.
 */
class ShareSheetModel(
    private val client: SharingClient,
    val resource: ShareResource,
    private val id: String,
    private val scope: CoroutineScope,
) {
    private val _state = MutableStateFlow(ShareSheetState())
    val state: StateFlow<ShareSheetState> = _state.asStateFlow()

    val options: List<GeneralAccessOption> get() = ShareOptions.of(resource)

    fun load() {
        _state.update { it.copy(loading = true, loadProblem = null) }
        scope.launch {
            try {
                val sharing = client.load(resource, id)
                _state.update { it.copy(loading = false, draft = ShareDraft(sharing)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, loadProblem = problem(e)) }
                return@launch
            }
            // The pickers' lists: a failure leaves them empty, the sharing still shows.
            runCatching { client.members(resource) }.onSuccess { m -> _state.update { it.copy(members = m) } }
            runCatching { client.roles(resource) }.onSuccess { r -> _state.update { it.copy(roles = r) } }
        }
    }

    fun edit(change: (ShareDraft) -> ShareDraft) = _state.update { s -> s.copy(draft = s.draft?.let(change), saveProblem = null) }

    /** Done: saves when something changed (else just closes), the whole sharing at once. */
    fun save(offline: Boolean) {
        val s = _state.value
        val draft = s.draft ?: return
        if (s.saving) return
        if (!draft.changed || !draft.canManage) {
            _state.update { it.copy(saved = true) }
            return
        }
        if (offline) {
            _state.update { it.copy(saveProblem = ShareProblem.OFFLINE) }
            return
        }
        _state.update { it.copy(saving = true, saveProblem = null) }
        scope.launch {
            try {
                val stored = client.save(resource, id, draft.current)
                _state.update { it.copy(saving = false, saved = true, draft = ShareDraft(stored)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(saving = false, saveProblem = problem(e)) }
            }
        }
    }

    private fun problem(e: Throwable): ShareProblem = when {
        SharingClient.isForbidden(e) -> ShareProblem.FORBIDDEN
        e is ApiError.Offline -> ShareProblem.OFFLINE
        else -> ShareProblem.FAILED
    }
}

class ShareSheetActions(
    val onEdit: ((ShareDraft) -> ShareDraft) -> Unit,
    val onDone: () -> Unit,
    val onCancel: () -> Unit,
    val onRetry: () -> Unit,
    /** Copies the resource's link; null: the host has none to give. */
    val onCopyLink: (() -> Unit)?,
)

/** The share sheet: full height on a phone (cognitive work, not a popup). */
@Composable
fun ShareSheet(
    title: String,
    options: List<GeneralAccessOption>,
    state: ShareSheetState,
    offline: Boolean,
    selfId: String?,
    actions: ShareSheetActions,
    resource: ShareResource = ShareResource.KNOWLEDGE_DOCUMENT,
) {
    LiaisonBottomSheet(onDismissRequest = actions.onCancel, modifier = Modifier.testTag(SharedTags.SHARE_SHEET)) {
        ShareSheetContent(title, options, state, offline, selfId, actions, Modifier.fillMaxHeight(), resource)
    }
}

private enum class Picking { PEOPLE, ROLES }

/** The sheet's content (also what the screenshot tests draw): sections People, Roles, General access. */
@Composable
fun ShareSheetContent(
    title: String,
    options: List<GeneralAccessOption>,
    state: ShareSheetState,
    offline: Boolean,
    selfId: String?,
    actions: ShareSheetActions,
    modifier: Modifier = Modifier,
    /** Whose sharing: names a contact's mailbox grants under "Also shared with". */
    resource: ShareResource = ShareResource.KNOWLEDGE_DOCUMENT,
) {
    var picking by remember { mutableStateOf<Picking?>(null) }
    val draft = state.draft
    val editable = draft != null && draft.canManage && !offline && !state.saving
    Column(modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = actions.onCancel, modifier = Modifier.testTag(SharedTags.SHARE_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) }
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).padding(horizontal = 8.dp))
            TextButton(onClick = actions.onDone, enabled = draft != null && !state.saving, modifier = Modifier.testTag(SharedTags.SHARE_DONE)) {
                Text(stringResource(if (state.saving) R.string.kernel_common_saving else R.string.native_share_done))
            }
        }
        if (offline) OfflineBanner()
        when {
            state.loading -> Column(Modifier.padding(16.dp).testTag(SharedTags.SHARE_LOADING)) {
                repeat(4) {
                    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth().height(44.dp).padding(vertical = 4.dp)) {}
                }
            }
            state.loadProblem != null || draft == null -> ErrorState(
                stringResource(if (state.loadProblem == ShareProblem.FORBIDDEN) R.string.kernel_sharing_forbidden else R.string.native_share_loadFailed),
                onRetry = if (state.loadProblem == ShareProblem.FORBIDDEN) null else actions.onRetry,
                testTag = SharedTags.SHARE_FAILED,
            )
            picking != null -> Picker(picking!!, draft, state, selfId, onPick = { id ->
                actions.onEdit { d -> if (picking == Picking.PEOPLE) d.addPerson(id) else d.addRole(id) }
                picking = null
            }, onClose = { picking = null })
            else -> Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                state.saveProblem?.let { p ->
                    Text(
                        stringResource(
                            when (p) {
                                ShareProblem.FORBIDDEN -> R.string.kernel_sharing_forbidden
                                ShareProblem.OFFLINE -> R.string.native_share_offline
                                ShareProblem.FAILED -> R.string.kernel_sharing_saveFailed
                            },
                        ),
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(SharedTags.SHARE_SAVE_ERROR).semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
                if (!draft.canManage) {
                    Text(
                        stringResource(R.string.kernel_sharing_ownerOnly),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(SharedTags.SHARE_OWNER_ONLY),
                    )
                }
                draft.loaded.ownerName?.let { owner ->
                    Text(
                        stringResource(R.string.native_share_owner, owner),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
                Section(stringResource(R.string.kernel_sharing_peopleWithAccess))
                if (draft.current.users.isEmpty()) Hint(stringResource(R.string.kernel_sharing_noOneElseHasBeenAdded))
                for (u in draft.current.users) {
                    val name = ShareDraft.personName(u, state.members) ?: stringResource(R.string.native_share_unknownPerson)
                    val email = state.members.firstOrNull { it.userId == u.userId }?.email
                    GrantRow(name, email, u.role, editable, SharedTags.sharePerson(u.userId), SharedTags.sharePersonRole(u.userId), SharedTags.sharePersonRemove(u.userId),
                        onRole = { r -> actions.onEdit { it.setPersonRole(u.userId, r) } },
                        onRemove = { actions.onEdit { it.removePerson(u.userId) } })
                }
                if (editable) AddRow(stringResource(R.string.kernel_sharing_addPeople), SharedTags.SHARE_ADD_PEOPLE) { picking = Picking.PEOPLE }
                Section(stringResource(R.string.kernel_sharing_rolesWithAccess))
                if (draft.current.roles.isEmpty()) Hint(stringResource(R.string.kernel_sharing_noRolesHaveBeenAddedYet))
                for (r in draft.current.roles) {
                    val name = ShareDraft.roleName(r, state.roles) ?: stringResource(R.string.native_share_unknownRole)
                    val count = state.roles.firstOrNull { it.roleId == r.roleId }?.memberCount
                    GrantRow(name, count?.let { pluralStringResource(R.plurals.native_share_memberCount, it.toInt(), it.toInt()) }, r.role, editable, SharedTags.shareRole(r.roleId), SharedTags.shareRoleRole(r.roleId), SharedTags.shareRoleRemove(r.roleId),
                        onRole = { role -> actions.onEdit { it.setRoleRole(r.roleId, role) } },
                        onRemove = { actions.onEdit { it.removeRole(r.roleId) } })
                }
                if (editable) AddRow(stringResource(R.string.kernel_sharing_addRoles), SharedTags.SHARE_ADD_ROLES) { picking = Picking.ROLES }
                if (draft.current.dimensions.isNotEmpty()) {
                    Section(stringResource(R.string.kernel_sharing_alsoSharedWith))
                    for (d in draft.current.dimensions) {
                        val label = when (val l = ShareDraft.dimensionLabel(resource, d)) {
                            is DimensionLabel.Mailbox -> stringResource(R.string.contacts_sharing_mailboxMembers, l.name)
                            DimensionLabel.SharedMailbox -> stringResource(R.string.contacts_sharing_sharedMailboxMembers)
                            is DimensionLabel.Raw -> l.text
                        }
                        val roleText = stringResource(if (d.role == ShareRole.EDITOR) R.string.kernel_sharing_editor else R.string.kernel_sharing_viewer)
                        ListItem(
                            headlineContent = { Text(label) },
                            trailingContent = {
                                if (!editable) {
                                    Text(roleText, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                } else {
                                    IconButton(onClick = { actions.onEdit { it.removeDimension(d.key, d.value) } }, modifier = Modifier.testTag(SharedTags.shareDimensionRemove(d.key, d.value))) {
                                        Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.kernel_sharing_removeShare, label))
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth().testTag(SharedTags.shareDimension(d.key, d.value)),
                        )
                    }
                }
                Section(stringResource(R.string.kernel_sharing_generalAccess))
                val selected = draft.selected(options)
                for (o in options) {
                    Row(
                        Modifier.fillMaxWidth()
                            .selectable(selected = o == selected, enabled = editable, role = Role.RadioButton) { actions.onEdit { it.setGeneral(o) } }
                            .padding(horizontal = 16.dp, vertical = 8.dp)
                            .testTag(SharedTags.shareGeneral(o.key)),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(selected = o == selected, onClick = null, enabled = editable)
                        Column(Modifier.padding(start = 12.dp).weight(1f)) {
                            Text(textOf(o.label), style = MaterialTheme.typography.bodyLarge)
                            Text(textOf(o.hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                actions.onCopyLink?.let { copy ->
                    HorizontalDivider(Modifier.padding(vertical = 8.dp))
                    Box(Modifier.padding(horizontal = 16.dp)) {
                        SecondaryButton(stringResource(R.string.native_share_copyLink), copy, testTag = SharedTags.SHARE_COPY_LINK)
                    }
                }
            }
        }
    }
}

@Composable
private fun Section(title: String) {
    Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 4.dp))
}

@Composable
private fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
}

@Composable
private fun AddRow(label: String, tag: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.padding(horizontal = 8.dp).testTag(tag)) {
        Icon(SharedIcons.PersonAdd, contentDescription = null, modifier = Modifier.size(18.dp))
        Spacer(Modifier.size(8.dp))
        Text(label)
    }
}

/** A person or role with access: name, detail, and Viewer / Editor with Remove (read-only for non-owners). */
@Composable
private fun GrantRow(
    name: String,
    detail: String?,
    role: ShareRole,
    editable: Boolean,
    tag: String,
    roleTag: String,
    removeTag: String,
    onRole: (ShareRole) -> Unit,
    onRemove: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    val roleText = stringResource(if (role == ShareRole.EDITOR) R.string.kernel_sharing_editor else R.string.kernel_sharing_viewer)
    ListItem(
        headlineContent = { Text(name) },
        supportingContent = detail?.let { { Text(it) } },
        trailingContent = {
            if (!editable) {
                Text(roleText, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                Box {
                    TextButton(onClick = { menu = true }, modifier = Modifier.testTag(roleTag)) { Text(roleText) }
                    LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text(stringResource(R.string.kernel_sharing_viewer)) }, onClick = { menu = false; onRole(ShareRole.VIEWER) }, modifier = Modifier.testTag("$roleTag.viewer"))
                        DropdownMenuItem(text = { Text(stringResource(R.string.kernel_sharing_editor)) }, onClick = { menu = false; onRole(ShareRole.EDITOR) }, modifier = Modifier.testTag("$roleTag.editor"))
                        DropdownMenuItem(text = { Text(stringResource(R.string.kernel_sharing_removeShare, name)) }, onClick = { menu = false; onRemove() }, modifier = Modifier.testTag(removeTag))
                    }
                }
            }
        },
        modifier = Modifier.fillMaxWidth().testTag(tag),
    )
}

/** "Add people…" / "Add roles…": search the ones not added yet, pick one (added as Viewer). */
@Composable
private fun Picker(kind: Picking, draft: ShareDraft, state: ShareSheetState, selfId: String?, onPick: (String) -> Unit, onClose: () -> Unit) {
    var query by remember { mutableStateOf("") }
    Column(Modifier.fillMaxWidth().testTag(SharedTags.SHARE_PICKER)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onClose, modifier = Modifier.testTag("${SharedTags.SHARE_PICKER}.close")) {
                Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.kernel_close))
            }
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                placeholder = { Text(stringResource(if (kind == Picking.PEOPLE) R.string.kernel_sharing_addPeople else R.string.kernel_sharing_addRoles)) },
                modifier = Modifier.weight(1f).testTag(SharedTags.SHARE_PICKER_SEARCH),
            )
        }
        Column(Modifier.verticalScroll(rememberScrollState())) {
            if (kind == Picking.PEOPLE) {
                for (m in draft.availableMembers(state.members, query, selfId)) {
                    ListItem(
                        headlineContent = { Text(m.name) },
                        supportingContent = { Text(m.email) },
                        modifier = Modifier.fillMaxWidth().selectable(selected = false, role = Role.Button) { onPick(m.userId) }.testTag(SharedTags.sharePick(m.userId)),
                    )
                }
            } else {
                for (r in draft.availableRoles(state.roles, query)) {
                    ListItem(
                        headlineContent = { Text(r.name) },
                        supportingContent = { Text(pluralStringResource(R.plurals.native_share_memberCount, r.memberCount.toInt(), r.memberCount.toInt())) },
                        leadingContent = { Icon(SharedIcons.Group, contentDescription = null) },
                        modifier = Modifier.fillMaxWidth().selectable(selected = false, role = Role.Button) { onPick(r.roleId) }.testTag(SharedTags.sharePick(r.roleId)),
                    )
                }
            }
        }
    }
}

/** The label of a general-access option: the web's i18n key, resolved from the generated catalog. */
@Composable
private fun textOf(key: String): String {
    val id = when (key) {
        "knowledge.access.restricted" -> R.string.knowledge_access_restricted
        "knowledge.access.restrictedHint" -> R.string.knowledge_access_restrictedHint
        "knowledge.access.orgView" -> R.string.knowledge_access_orgView
        "knowledge.access.orgViewHint" -> R.string.knowledge_access_orgViewHint
        "knowledge.access.orgEdit" -> R.string.knowledge_access_orgEdit
        "knowledge.access.orgEditHint" -> R.string.knowledge_access_orgEditHint
        "knowledge.access.clevel" -> R.string.knowledge_access_clevel
        "knowledge.access.clevelHint" -> R.string.knowledge_access_clevelHint
        "kernel.dashboards.sharing.restricted" -> R.string.kernel_dashboards_sharing_restricted
        "kernel.dashboards.sharing.restrictedHint" -> R.string.kernel_dashboards_sharing_restrictedHint
        "kernel.dashboards.sharing.orgView" -> R.string.kernel_dashboards_sharing_orgView
        "kernel.dashboards.sharing.orgViewHint" -> R.string.kernel_dashboards_sharing_orgViewHint
        "kernel.dashboards.sharing.orgEdit" -> R.string.kernel_dashboards_sharing_orgEdit
        "kernel.dashboards.sharing.orgEditHint" -> R.string.kernel_dashboards_sharing_orgEditHint
        "kernel.dashboards.tables.access.none" -> R.string.kernel_dashboards_tables_access_none
        "kernel.dashboards.tables.access.viewer" -> R.string.kernel_dashboards_tables_access_viewer
        "kernel.dashboards.tables.access.editor" -> R.string.kernel_dashboards_tables_access_editor
        "contacts.sharing.private" -> R.string.contacts_sharing_private
        "contacts.sharing.privateHint" -> R.string.contacts_sharing_privateHint
        "contacts.sharing.orgView" -> R.string.contacts_sharing_orgView
        "contacts.sharing.orgViewHint" -> R.string.contacts_sharing_orgViewHint
        "contacts.sharing.orgEdit" -> R.string.contacts_sharing_orgEdit
        "contacts.sharing.orgEditHint" -> R.string.contacts_sharing_orgEditHint
        else -> return key
    }
    return stringResource(id)
}
