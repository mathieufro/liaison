// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.AssignRoleRequest
import sh.liaison.core.contract.CreateDocumentTemplateRuleRequest
import sh.liaison.core.contract.CreateInviteRequest
import sh.liaison.core.contract.CreateRoleRequest
import sh.liaison.core.contract.DeactivateUserRequest
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetOrgData
import sh.liaison.core.contract.GrantRoleDimensionRequest
import sh.liaison.core.contract.GrantRoleScopeRequest
import sh.liaison.core.contract.GrantUserDimensionRequest
import sh.liaison.core.contract.GrantUserScopeRequest
import sh.liaison.core.contract.ListDocumentTemplateRulesDataItem
import sh.liaison.core.contract.MergeImportedUserData
import sh.liaison.core.contract.MergeImportedUserRequest
import sh.liaison.core.contract.PreviewDocumentTemplateData
import sh.liaison.core.contract.PreviewDocumentTemplateRequest
import sh.liaison.core.contract.PreviewImportData
import sh.liaison.core.contract.PreviewImportRequest
import sh.liaison.core.contract.RenameAdminUserRequest
import sh.liaison.core.contract.SetUserHiddenAppsRequest
import sh.liaison.core.contract.UndoImportData
import sh.liaison.core.contract.UpdateDocumentTemplateRuleRequest
import sh.liaison.core.contract.UpdateOrgRequest

/** What an undo answered: done (rows deleted, records kept because they changed since), or refused. */
sealed interface UndoOutcome {
    data class Done(val deleted: Long, val kept: Int) : UndoOutcome

    /** The catalog key of the refusal (`kernel.imports.errors.<code>` or the generic one). */
    data class Refused(val key: String) : UndoOutcome
}

/** A role delete: done, or refused with the server's words (a role with members, a system role). */
sealed interface RoleDeleteOutcome {
    data object Deleted : RoleDeleteOutcome

    data class Refused(val code: String?, val message: String) : RoleDeleteOutcome
}

/**
 * The admin screens' REST (`/api/admin/...`, `/api/org...`, `/api/imports...`, `/api/credits/...`,
 * `/api/document-template*`), typed LiaisonApi calls only, the web pages' semantics:
 * - creates a person may press again (invite, role, org export, import upload and start)
 *   carry the screen's request key (RequestKeys) and answer the created id only;
 * - grants and revokes are set-style (a revoke or a member removal answered 404 is done);
 * - refusals the server guards (last admin, role with members, more rights than the admin
 *   holds) come back as outcomes carrying the server's own words, never retried.
 */
class AdminClient(private val api: LiaisonApi) {
    val origin: String get() = api.server.origin

    // ---- people --------------------------------------------------------------------------

    /** The next page of [view] after [loaded]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun nextPeople(view: UsersView, loaded: PeoplePage): PeoplePage {
        val page = loaded.page + 1
        val answer = api.listAdminUsers(page = page.toString(), limit = PeoplePage.PAGE_SIZE.toString(), kind = view.wire)
        return loaded.plus(answer.data, answer.meta?.total ?: (loaded.rows.size + answer.data.size).toLong(), page)
    }

    /** How many import placeholders exist ("Imported ({count})"). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun importedCount(): Long = api.listAdminUsers(limit = "1", kind = UsersView.IMPORTED.wire).let { it.meta?.total ?: it.data.size.toLong() }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun person(id: String): GetAdminUserData = api.getAdminUser(id)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun invite(draft: InviteDraft, idempotencyKey: String): InviteOutcome {
        val email = draft.email.trim()
        return try {
            api.createInvite(CreateInviteRequest(email = email, roleId = requireNotNull(draft.roleId)), idempotencyKey)
            InviteOutcome.Sent(email)
        } catch (e: ApiError.Http) {
            when {
                e.status == 403 -> InviteOutcome.Outranked
                e.status == 409 && (e.code == null || e.code == "USER_EXISTS") && e.serverMessage.contains("exists") ->
                    InviteOutcome.Exists(e.serverMessage, e.details["existingUserId"])
                e.status >= 500 -> throw e
                else -> InviteOutcome.Refused(e.code, e.serverMessage)
            }
        }
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun rename(userId: String, name: String): GetAdminUserData = api.renameAdminUser(userId, RenameAdminUserRequest(name.trim())).data

    /** Deactivates [userId]; [accountsTo] answers the server's question once it asked it. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deactivate(userId: String, accountsTo: AccountsTo?): DeactivateOutcome = try {
        when (accountsTo) {
            // No answer yet: the field is left out, so the server asks when the person owns anything.
            null -> api.deactivateUser(userId, DeactivateUserRequest(accountsTo = null))
            is AccountsTo.Person -> api.deactivateUser(userId, DeactivateUserRequest(accountsTo = accountsTo.userId))
            AccountsTo.Nobody -> api.deactivateUserLeavingAccounts(userId)
        }
        DeactivateOutcome.Done
    } catch (e: ApiError.Http) {
        if (e.status >= 500) throw e
        DeactivateOutcome.of(e)
    }

    /** Reactivates [userId]; a refusal comes back with its code (`IMPORT_PLACEHOLDER`, a seat cap). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun reactivate(userId: String) {
        api.reactivateUser(userId)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setRole(userId: String, roleId: String, on: Boolean) {
        if (on) api.assignRole(roleId, AssignRoleRequest(userId)) else gone { api.removeRoleMember(roleId, userId) }
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setUserScope(userId: String, scope: String, on: Boolean) {
        if (on) api.grantUserScope(userId, GrantUserScopeRequest(scope)) else gone { api.revokeUserScope(userId, scope) }
    }

    /** Replaces the values of one dimension granted directly to [userId] (none: the grant goes). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setUserDimension(userId: String, dimension: String, values: List<String>) {
        if (values.isEmpty()) gone { api.revokeUserDimension(userId, dimension) } else api.grantUserDimension(userId, GrantUserDimensionRequest(dimension, values))
    }

    /** The org's apps by name, sorted (the apps a person's sidebar can hide). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun orgApps(): List<String> = api.listOrgApps().data.map { it.name }.sorted()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun hiddenApps(userId: String): List<String> = api.getUserHiddenApps(userId).hiddenSidebarApps

    /** Replaces the apps hidden from [userId]'s sidebar (PUT: the whole list). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setHiddenApps(userId: String, apps: List<String>): List<String> =
        api.setUserHiddenApps(userId, SetUserHiddenAppsRequest(apps.distinct().sorted())).hiddenSidebarApps

    /** What linking the import placeholder [placeholderId] to [targetUserId] moves ([dryRun]) or moved. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun merge(placeholderId: String, targetUserId: String, dryRun: Boolean): MergeImportedUserData =
        api.mergeImportedUser(placeholderId, MergeImportedUserRequest(dryRun = dryRun, targetUserId = targetUserId)).data

    // ---- roles ---------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun roles() = api.listRoles()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun role(id: String) = api.getRole(id)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createRole(name: String, description: String?, idempotencyKey: String): String =
        api.createRole(CreateRoleRequest(description = description?.trim()?.ifEmpty { null }, name = name.trim()), idempotencyKey)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteRole(id: String): RoleDeleteOutcome = try {
        gone { api.deleteRole(id) }
        RoleDeleteOutcome.Deleted
    } catch (e: ApiError.Http) {
        if (e.status >= 500) throw e
        RoleDeleteOutcome.Refused(e.code, e.serverMessage)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setRoleScope(roleId: String, scope: String, on: Boolean) {
        if (on) api.grantRoleScope(roleId, GrantRoleScopeRequest(scope)) else gone { api.revokeRoleScope(roleId, scope) }
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setRoleDimension(roleId: String, dimension: String, values: List<String>) {
        if (values.isEmpty()) gone { api.revokeRoleDimension(roleId, dimension) } else api.grantRoleDimension(roleId, GrantRoleDimensionRequest(dimension, values))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun scopeCatalog() = api.getScopeCatalog()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun dimensionCatalog() = api.getDimensionCatalog()

    // ---- organization --------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun org(): GetOrgData = api.getOrg()

    /** Saves the fields that changed from [before] (PATCH: an unchanged field is not sent). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun saveOrg(before: GetOrgData, draft: OrgDraft): GetOrgData = api.updateOrg(
        UpdateOrgRequest(
            businessHours = null, caps = null,
            defaultLocale = draft.defaultLocale.trim().takeIf { it != before.defaultLocale },
            name = draft.name.trim().takeIf { it != before.name },
            settings = null,
            timezone = draft.timezone.trim().takeIf { it != before.timezone },
            updateChecksEnabled = null,
        ),
    ).data

    /** Turns the self-hosted server's update checks on or off (System). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setUpdateChecks(on: Boolean): GetOrgData =
        api.updateOrg(UpdateOrgRequest(businessHours = null, caps = null, defaultLocale = null, name = null, settings = null, timezone = null, updateChecksEnabled = on)).data

    @Throws(ApiError::class, CancellationException::class)
    suspend fun usage() = api.getOrgUsage()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun exports(nowMs: Long): List<ExportRow> = api.listOrgExports().map { ExportRow.of(it, nowMs) }

    /** Starts an org export; a second press after a lost answer makes one export. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun startExport(idempotencyKey: String): String = api.startOrgExport(idempotencyKey)

    /** A fresh download link for a ready export (never cached: it expires in minutes). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun exportDownload(id: String, nowMs: Long): ExportDownload =
        api.getOrgExportDownload(id).let { ExportDownload.of(it.url, origin, it.expiresInSec, nowMs) }

    /** The bearer headers for a download on the server's own origin (never for storage). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun headersFor(download: ExportDownload): Map<String, String> = if (download.sendsBearer) api.authorizedHeaders() else emptyMap()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun importRuns(): List<ImportRunRow> = api.listImports().map(ImportRunRow::of)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun undoImport(id: String): UndoOutcome = try {
        val r: UndoImportData = api.undoImport(id)
        UndoOutcome.Done(r.deleted, r.refused.size)
    } catch (e: ApiError.Http) {
        if (e.status >= 500) throw e
        UndoOutcome.Refused(ImportRunRow.undoErrorKey(e.code))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun transforms() = api.listImportTransforms()

    /** Previews [transform] over the uploaded [fileIds] (a read: nothing is written). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun previewImport(transform: sh.liaison.core.contract.ListImportTransformsDataItem, fileIds: List<String>, sourceLabel: String, placeholders: Boolean): PreviewImportData =
        api.previewImport(
            PreviewImportRequest(
                fileIds = fileIds.takeIf { transform.sourceType == "upload" },
                placeholders = placeholders,
                sourceLabel = ImportLabel.of(sourceLabel, transform.name),
                transform = transform.name,
                version = transform.version,
            ),
        )

    /** Starts a previewed import; a second press after a lost answer starts it once. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun startImport(previewId: String, idempotencyKey: String): String = api.startImportPreview(previewId, idempotencyKey).runId

    // ---- usage and system ----------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun balance() = api.getCreditBalance()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun activity(range: UsageRange, nowMs: Long, userId: String?) =
        UsageChart.window(range, nowMs).let { (from, to) -> api.getCreditUsage(range.period, from, to, userId) }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun nextTransactions(loaded: TransactionPages, filters: UsageFilters): TransactionPages {
        val page = api.listCreditTransactions(cursor = loaded.cursor, limit = TRANSACTIONS_PAGE.toString(), userId = filters.userId, model = filters.model, type = filters.type)
        return loaded.plus(page.items, page.cursor, page.hasMore)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun versionCheck() = api.getVersionCheck()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun health() = api.getSystemHealth()

    // ---- documents -----------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun templates() = TemplateList.rows(api.listDocumentTemplates())

    @Throws(ApiError::class, CancellationException::class)
    suspend fun template(id: String) = api.getDocumentTemplate(id)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun rules(recordType: String?): List<ListDocumentTemplateRulesDataItem> = api.listDocumentTemplateRules(recordType)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun recordTypes() = api.listDocumentRecordTypes()

    /** The template rendered with sample values (or a record): a PDF in the answer, never a storage URL. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun preview(templateId: String, recordId: String? = null): PreviewDocumentTemplateData =
        api.previewDocumentTemplate(templateId, PreviewDocumentTemplateRequest(recordId))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archiveTemplate(id: String) {
        gone { api.archiveDocumentTemplate(id) }
    }

    /**
     * Creates a rule asking for [templateId]. Not keyed on the server: the screen sends one at
     * a time and, after a lost answer, re-reads the rules before offering Create again.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createRule(templateId: String, recordType: String, draft: RuleDraft): ListDocumentTemplateRulesDataItem =
        api.createDocumentTemplateRule(
            CreateDocumentTemplateRuleRequest(
                enabled = true, name = draft.name.trim(), note = draft.trimmedNote, recordType = recordType,
                templateIds = listOf(templateId), `when` = draft.whenJson(),
            ),
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun updateRule(id: String, draft: RuleDraft): ListDocumentTemplateRulesDataItem =
        api.updateDocumentTemplateRule(
            id,
            UpdateDocumentTemplateRuleRequest(enabled = null, name = draft.name.trim(), note = draft.trimmedNote, recordType = null, templateIds = null, `when` = draft.whenJson()),
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setRuleEnabled(id: String, on: Boolean): ListDocumentTemplateRulesDataItem =
        api.updateDocumentTemplateRule(id, UpdateDocumentTemplateRuleRequest(enabled = on, name = null, note = null, recordType = null, templateIds = null, `when` = null))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteRule(id: String) {
        gone { api.deleteDocumentTemplateRule(id) }
    }

    /** Runs a delete or revoke: answered 404, it is done (someone else, or an earlier lost answer, did it). */
    private suspend fun gone(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    companion object {
        const val TRANSACTIONS_PAGE = 50
    }
}
