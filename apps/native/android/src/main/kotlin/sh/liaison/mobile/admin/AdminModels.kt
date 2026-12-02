// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.admin

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.admin.AccountsTo
import sh.liaison.core.admin.AdminCache
import sh.liaison.core.admin.AdminClient
import sh.liaison.core.admin.AdminRights
import sh.liaison.core.admin.CachedAdmin
import sh.liaison.core.admin.DeactivateOutcome
import sh.liaison.core.admin.InviteDraft
import sh.liaison.core.admin.InviteOutcome
import sh.liaison.core.admin.PeoplePage
import sh.liaison.core.admin.RoleDeleteOutcome
import sh.liaison.core.admin.ToggleQueue
import sh.liaison.core.admin.UsersView
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetDimensionCatalogDataItem
import sh.liaison.core.contract.GetRoleData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.ListRolesDataItem
import sh.liaison.core.contract.MergeImportedUserData
import sh.liaison.mobile.app.WorkspaceModel

/** A read as a screen shows it: the value (fresh or cached), loading, failed (never shown as empty), stale. */
data class Load<T>(val value: T? = null, val loading: Boolean = true, val failed: Problem? = null, val stale: Boolean = false) {
    fun loaded(v: T) = Load(v, loading = false)
}

/** Why a read or a write did not happen: the screen words each one. */
enum class Problem { OFFLINE, NO_ACCESS, GONE, FAILED }

fun problemOf(e: Throwable): Problem = when (e) {
    is ApiError.Offline -> Problem.OFFLINE
    is ApiError.Http -> when (e.status) {
        401, 403 -> Problem.NO_ACCESS
        404 -> Problem.GONE
        else -> Problem.FAILED
    }
    else -> Problem.FAILED
}

/** Something to tell the person once (a calm toast): a catalog string id and its arguments, or the server's own words. */
sealed interface Notice {
    data class Text(val res: Int, val args: List<Any> = emptyList()) : Notice

    data class Server(val message: String) : Notice
}

/** What the admin screens need of a workspace: the client, the cache, the person's scopes, and the error sink. */
class AdminDeps(
    val client: AdminClient,
    private val cacheOf: () -> AdminCache?,
    val selfId: () -> String?,
    val scopes: suspend () -> List<String>,
    val offline: () -> Boolean,
    private val onError: (ApiError) -> Unit = {},
) {
    suspend fun <T> cached(read: (AdminCache) -> CachedAdmin<T>?): CachedAdmin<T>? =
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { read(it) }.getOrNull() } }

    suspend fun store(write: (AdminCache) -> Unit) {
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { write(it) } } }
    }

    fun handle(e: Throwable) {
        (e as? ApiError)?.let(onError)
    }

    companion object {
        fun of(workspace: WorkspaceModel, offline: () -> Boolean): AdminDeps = AdminDeps(
            AdminClient(workspace.connection.api),
            cacheOf = {
                val cache = workspace.connection.cache
                val scope = workspace.connection.sessionScope.value
                if (cache != null && scope != null) AdminCache(cache, scope) else null
            },
            selfId = { workspace.connection.sessionScope.value?.userId },
            scopes = { workspace.connection.api.grantedScopes() },
            offline = offline,
            onError = workspace::handle,
        )
    }
}

/**
 * Reads [fresh] into [into], showing [cached] first (offline: the cached copy with the
 * calm indicator; a failure is never an empty state, checklist 10).
 */
internal suspend fun <T> loadInto(
    deps: AdminDeps,
    into: MutableStateFlow<Load<T>>,
    cached: (suspend () -> CachedAdmin<T>?)?,
    store: (suspend (T) -> Unit)?,
    fresh: suspend () -> T,
) {
    val old = cached?.invoke()
    into.update { Load(it.value ?: old?.value, loading = true, stale = old?.stale ?: false) }
    try {
        val v = fresh()
        into.value = Load(v, loading = false)
        store?.invoke(v)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        deps.handle(e)
        into.update { Load(it.value, loading = false, failed = problemOf(e), stale = it.value != null) }
    }
}

/** Runs a write: refused at once offline (S17), else [block]; a failure becomes a notice. */
internal fun CoroutineScope.write(deps: AdminDeps, notify: (Notice) -> Unit, busy: MutableStateFlow<Boolean>? = null, block: suspend () -> Unit) {
    if (deps.offline()) {
        notify(Notice.Text(sh.liaison.mobile.R.string.native_admin_offlineWrite))
        return
    }
    if (busy?.value == true) return
    busy?.value = true
    launch {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Http) {
            deps.handle(e)
            notify(if (e.status == 403) Notice.Text(sh.liaison.mobile.R.string.native_admin_noRight) else Notice.Server(e.serverMessage))
        } catch (e: Throwable) {
            deps.handle(e)
            notify(Notice.Text(if (e is ApiError.Offline) sh.liaison.mobile.R.string.native_admin_offlineWrite else sh.liaison.mobile.R.string.native_admin_writeFailed))
        } finally {
            busy?.value = false
        }
    }
}

// ---- people ---------------------------------------------------------------------------------

data class PeopleState(
    val view: UsersView = UsersView.PEOPLE,
    val page: Load<PeoplePage> = Load(),
    val importedCount: Long? = null,
    val query: String = "",
    val loadingMore: Boolean = false,
)

class PeopleModel(private val deps: AdminDeps, private val scope: CoroutineScope) {
    private val page = MutableStateFlow(Load<PeoplePage>())
    private val _state = MutableStateFlow(PeopleState())
    val state: StateFlow<PeopleState> = _state.asStateFlow()

    fun start() = reload()

    fun reload() {
        val view = _state.value.view
        scope.launch {
            loadInto(deps, page, { deps.cached { it.people(view) } }, { v -> deps.store { it.putPeople(view, v) } }) {
                deps.client.nextPeople(view, PeoplePage())
            }
            _state.update { it.copy(page = page.value) }
        }
        scope.launch { runCatching { deps.client.importedCount() }.onSuccess { n -> _state.update { it.copy(importedCount = n) } } }
    }

    fun setView(view: UsersView) {
        if (view == _state.value.view) return
        _state.update { it.copy(view = view, page = Load(), query = "") }
        page.value = Load()
        reload()
    }

    fun setQuery(q: String) = _state.update { it.copy(query = q) }

    /** The next page, until the last person (checklist 4). */
    fun loadMore() {
        val current = _state.value.page.value ?: return
        if (!current.hasMore || _state.value.loadingMore || deps.offline()) return
        _state.update { it.copy(loadingMore = true) }
        scope.launch {
            try {
                val next = deps.client.nextPeople(_state.value.view, current)
                _state.update { it.copy(page = it.page.loaded(next), loadingMore = false) }
                deps.store { c -> c.putPeople(_state.value.view, next) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                deps.handle(e)
                _state.update { it.copy(loadingMore = false, page = it.page.copy(failed = problemOf(e))) }
            }
        }
    }
}

// ---- invite ---------------------------------------------------------------------------------

data class InviteState(
    val draft: InviteDraft = InviteDraft(),
    val roles: Load<List<ListRolesDataItem>> = Load(),
    val sending: Boolean = false,
    /** The last refusal or check, as the screen shows it under the form. */
    val problem: InviteProblemView? = null,
)

sealed interface InviteProblemView {
    data class Key(val res: Int) : InviteProblemView

    data class Server(val message: String) : InviteProblemView

    /** The address is already a member: offers "View existing user" when the server named them. */
    data class Exists(val message: String, val userId: String?) : InviteProblemView
}

class InviteModel(private val deps: AdminDeps, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val roles = MutableStateFlow(Load<List<ListRolesDataItem>>())
    private val _state = MutableStateFlow(InviteState())
    val state: StateFlow<InviteState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch {
            loadInto(deps, roles, { deps.cached { it.roles() } }, null) { deps.client.roles() }
            _state.update { it.copy(roles = roles.value) }
        }
    }

    fun edit(draft: InviteDraft) = _state.update { it.copy(draft = draft, problem = null) }

    fun send(onSent: () -> Unit) {
        val draft = _state.value.draft
        draft.problem()?.let { p ->
            _state.update { it.copy(problem = InviteProblemView.Key(problemRes(p))) }
            return
        }
        scope.write(deps, notify, busy) {
            _state.update { it.copy(sending = true) }
            try {
                val key = keys.key("invite", draft.payload)
                val outcome = try {
                    deps.client.invite(draft, key)
                } catch (e: Throwable) {
                    keys.failed("invite", e)
                    throw e
                }
                keys.answered("invite")
                when (outcome) {
                    is InviteOutcome.Sent -> {
                        notify(Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_inviteSent, listOf(outcome.email)))
                        onSent()
                    }
                    InviteOutcome.Outranked -> _state.update { it.copy(problem = InviteProblemView.Key(sh.liaison.mobile.R.string.kernel_settingsUi_youCanTAssignARole)) }
                    is InviteOutcome.Exists -> _state.update { it.copy(problem = InviteProblemView.Exists(outcome.message, outcome.existingUserId)) }
                    is InviteOutcome.Refused -> _state.update { it.copy(problem = InviteProblemView.Server(outcome.message)) }
                }
            } finally {
                _state.update { it.copy(sending = false) }
            }
        }
    }

    private fun problemRes(p: sh.liaison.core.admin.InviteProblem): Int = when (p) {
        sh.liaison.core.admin.InviteProblem.NO_EMAIL -> sh.liaison.mobile.R.string.kernel_settingsUi_pleaseEnterAnEmailAddress
        sh.liaison.core.admin.InviteProblem.BAD_EMAIL -> sh.liaison.mobile.R.string.kernel_settingsUi_pleaseEnterAValidEmailAddress
        sh.liaison.core.admin.InviteProblem.NO_ROLE -> sh.liaison.mobile.R.string.kernel_settingsUi_pleaseSelectARole
    }
}

// ---- one person -----------------------------------------------------------------------------

data class PersonState(
    val person: Load<GetAdminUserData> = Load(),
    val roles: List<ListRolesDataItem> = emptyList(),
    val dimensions: List<GetDimensionCatalogDataItem> = emptyList(),
    val hiddenApps: List<String>? = null,
    /** The apps that can be hidden from the sidebar (the org's apps). */
    val apps: List<String> = emptyList(),
    /** Role and scope toggles as last chosen (shown over the server's state until it answers). */
    val wishes: Map<String, Boolean> = emptyMap(),
    /** Asked by the server on deactivate: who takes over the companies and deals. */
    val accountsQuestion: DeactivateOutcome.AskAccountsTo? = null,
    val merge: MergeState? = null,
    val busy: Boolean = false,
    val selfId: String? = null,
)

/** Linking an import placeholder to a person: the chosen person and the preview of what moves. */
data class MergeState(val targetId: String? = null, val targetName: String? = null, val preview: MergeImportedUserData? = null, val previewing: Boolean = false)

class PersonModel(private val deps: AdminDeps, private val userId: String, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val person = MutableStateFlow(Load<GetAdminUserData>())
    private val _state = MutableStateFlow(PersonState(selfId = deps.selfId()))
    val state: StateFlow<PersonState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)
    private val toggles = ToggleQueue { key, on ->
        val (kind, value) = key.split('|', limit = 2)
        if (kind == "role") deps.client.setRole(userId, value, on) else deps.client.setUserScope(userId, value, on)
    }

    fun start() = reload()

    fun reload() {
        scope.launch {
            loadInto(deps, person, { deps.cached { it.person(userId) } }, { v -> deps.store { it.putPerson(v) } }) { deps.client.person(userId) }
            _state.update { it.copy(person = person.value) }
        }
        scope.launch { runCatching { deps.client.roles() }.onSuccess { r -> _state.update { it.copy(roles = r) } } }
        scope.launch { runCatching { deps.client.dimensionCatalog() }.onSuccess { d -> _state.update { it.copy(dimensions = d) } } }
        scope.launch { runCatching { deps.client.hiddenApps(userId) }.onSuccess { h -> _state.update { it.copy(hiddenApps = h) } } }
    }

    fun setApps(apps: List<String>) = _state.update { it.copy(apps = apps) }

    private fun toggle(key: String, on: Boolean) {
        if (deps.offline()) {
            notify(Notice.Text(sh.liaison.mobile.R.string.native_admin_offlineWrite))
            return
        }
        _state.update { it.copy(wishes = it.wishes + (key to on)) }
        scope.launch {
            try {
                toggles.set(key, on)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                deps.handle(e)
                notify(if ((e as? ApiError.Http)?.status == 403) Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_youCanTAssignARole) else Notice.Text(sh.liaison.mobile.R.string.native_admin_writeFailed))
            }
            _state.update { it.copy(wishes = it.wishes - key) }
            refreshPerson()
        }
    }

    fun setRole(roleId: String, on: Boolean) = toggle("role|$roleId", on)

    fun setScope(scope: String, on: Boolean) = toggle("scope|$scope", on)

    fun setDimension(key: String, values: List<String>) = scope.write(deps, notify) {
        deps.client.setUserDimension(userId, key, values)
        refreshPerson()
    }

    fun setHidden(app: String, hidden: Boolean) {
        val current = _state.value.hiddenApps ?: return
        val next = if (hidden) current + app else current - app
        _state.update { it.copy(hiddenApps = next) }
        scope.write(deps, notify) {
            try {
                val saved = deps.client.setHiddenApps(userId, next)
                _state.update { it.copy(hiddenApps = saved) }
            } catch (e: Throwable) {
                _state.update { it.copy(hiddenApps = current) }
                throw e
            }
        }
    }

    fun rename(name: String) = scope.write(deps, notify, busy) {
        val v = deps.client.rename(userId, name)
        person.value = Load(v, loading = false)
        _state.update { it.copy(person = person.value) }
        deps.store { it.putPerson(v) }
        notify(Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_identityUpdated))
    }

    /** Deactivates; the first press may come back with the server's question ([PersonState.accountsQuestion]). */
    fun deactivate(answer: AccountsTo?) = scope.write(deps, notify, busy) {
        when (val r = deps.client.deactivate(userId, answer)) {
            DeactivateOutcome.Done -> {
                _state.update { it.copy(accountsQuestion = null) }
                notify(Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_userDeactivated))
                refreshPerson()
            }
            is DeactivateOutcome.AskAccountsTo -> _state.update { it.copy(accountsQuestion = r) }
            is DeactivateOutcome.Refused -> {
                _state.update { it.copy(accountsQuestion = null) }
                notify(Notice.Server(r.message))
            }
        }
    }

    fun dismissQuestion() = _state.update { it.copy(accountsQuestion = null) }

    fun reactivate() = scope.write(deps, notify, busy) {
        try {
            deps.client.reactivate(userId)
            notify(Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_userReactivated))
            refreshPerson()
        } catch (e: ApiError.Http) {
            if (e.code == "IMPORT_PLACEHOLDER") notify(Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_importedUserCannotBeReactivated)) else throw e
        }
    }

    // ---- link an imported author --------------------------------------------------------------

    fun startMerge() = _state.update { it.copy(merge = MergeState()) }

    fun cancelMerge() = _state.update { it.copy(merge = null) }

    fun pickMergeTarget(id: String, name: String) {
        _state.update { it.copy(merge = MergeState(id, name, previewing = true)) }
        scope.write(deps, notify) {
            try {
                val preview = deps.client.merge(userId, id, dryRun = true)
                _state.update { s -> s.copy(merge = s.merge?.takeIf { it.targetId == id }?.copy(preview = preview, previewing = false)) }
            } catch (e: Throwable) {
                _state.update { s -> s.copy(merge = s.merge?.copy(previewing = false)) }
                throw e
            }
        }
    }

    fun confirmMerge(onDone: () -> Unit) {
        val target = _state.value.merge?.targetId ?: return
        scope.write(deps, notify, busy) {
            deps.client.merge(userId, target, dryRun = false)
            _state.update { it.copy(merge = null) }
            notify(Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_mergeImportedDone))
            onDone()
        }
    }

    private suspend fun refreshPerson() {
        runCatching { deps.client.person(userId) }.onSuccess { v ->
            person.value = Load(v, loading = false)
            _state.update { it.copy(person = person.value) }
            deps.store { it.putPerson(v) }
        }
    }
}

// ---- roles ----------------------------------------------------------------------------------

class RolesModel(private val deps: AdminDeps, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(Load<List<ListRolesDataItem>>())
    val state: StateFlow<Load<List<ListRolesDataItem>>> = _state.asStateFlow()

    fun start() = scope.launch {
        loadInto(deps, _state, { deps.cached { it.roles() } }, { v -> deps.store { it.putRoles(v) } }) { deps.client.roles() }
    }
}

data class NewRoleState(val name: String = "", val description: String = "", val sending: Boolean = false, val missingName: Boolean = false)

class NewRoleModel(private val deps: AdminDeps, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val _state = MutableStateFlow(NewRoleState())
    val state: StateFlow<NewRoleState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private val busy = MutableStateFlow(false)

    fun edit(name: String, description: String) = _state.update { it.copy(name = name, description = description, missingName = false) }

    fun create(onCreated: (String) -> Unit) {
        val s = _state.value
        if (s.name.isBlank()) {
            _state.update { it.copy(missingName = true) }
            return
        }
        scope.write(deps, notify, busy) {
            _state.update { it.copy(sending = true) }
            try {
                val key = keys.key("role", "${s.name.trim()}|${s.description.trim()}")
                val id = try {
                    deps.client.createRole(s.name, s.description, key)
                } catch (e: Throwable) {
                    keys.failed("role", e)
                    throw e
                }
                keys.answered("role")
                onCreated(id)
            } finally {
                _state.update { it.copy(sending = false) }
            }
        }
    }
}

data class RoleState(
    val role: Load<GetRoleData> = Load(),
    val catalog: List<GetScopeCatalogDataItem> = emptyList(),
    val dimensions: List<GetDimensionCatalogDataItem> = emptyList(),
    val wishes: Map<String, Boolean> = emptyMap(),
    val query: String = "",
    val busy: Boolean = false,
)

class RoleModel(private val deps: AdminDeps, private val roleId: String, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val role = MutableStateFlow(Load<GetRoleData>())
    private val _state = MutableStateFlow(RoleState())
    val state: StateFlow<RoleState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)
    private val toggles = ToggleQueue { s, on -> deps.client.setRoleScope(roleId, s, on) }

    fun start() {
        scope.launch {
            loadInto(deps, role, { deps.cached { it.role(roleId) } }, { v -> deps.store { it.putRole(v) } }) { deps.client.role(roleId) }
            _state.update { it.copy(role = role.value) }
        }
        scope.launch { runCatching { deps.client.scopeCatalog() }.onSuccess { c -> _state.update { it.copy(catalog = c) } } }
        scope.launch { runCatching { deps.client.dimensionCatalog() }.onSuccess { d -> _state.update { it.copy(dimensions = d) } } }
    }

    fun setQuery(q: String) = _state.update { it.copy(query = q) }

    fun setScope(s: String, on: Boolean) {
        if (deps.offline()) {
            notify(Notice.Text(sh.liaison.mobile.R.string.native_admin_offlineWrite))
            return
        }
        _state.update { it.copy(wishes = it.wishes + (s to on)) }
        scope.launch {
            try {
                toggles.set(s, on)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                deps.handle(e)
                notify(Notice.Text(if (on) sh.liaison.mobile.R.string.kernel_settingsUi_failedToGrantPermission else sh.liaison.mobile.R.string.kernel_settingsUi_failedToRevokePermission))
            }
            _state.update { it.copy(wishes = it.wishes - s) }
            refresh()
        }
    }

    fun setDimension(key: String, values: List<String>) = scope.write(deps, notify) {
        deps.client.setRoleDimension(roleId, key, values)
        refresh()
    }

    fun removeMember(userId: String) = scope.write(deps, notify) {
        deps.client.setRole(userId, roleId, on = false)
        refresh()
    }

    fun delete(onDeleted: () -> Unit) = scope.write(deps, notify, busy) {
        when (val r = deps.client.deleteRole(roleId)) {
            RoleDeleteOutcome.Deleted -> {
                notify(Notice.Text(sh.liaison.mobile.R.string.kernel_settingsUi_roleDeleted))
                onDeleted()
            }
            is RoleDeleteOutcome.Refused -> notify(Notice.Server(r.message))
        }
    }

    private suspend fun refresh() {
        runCatching { deps.client.role(roleId) }.onSuccess { v ->
            role.value = Load(v, loading = false)
            _state.update { it.copy(role = role.value) }
            deps.store { it.putRole(v) }
        }
    }
}

/** The person's rights, read once per screen (the token's scopes). */
suspend fun AdminDeps.rights(): AdminRights = AdminRights(runCatching { scopes() }.getOrDefault(emptyList()))
