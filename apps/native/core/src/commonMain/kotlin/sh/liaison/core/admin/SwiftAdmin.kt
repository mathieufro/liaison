// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetCreditBalanceData
import sh.liaison.core.contract.GetDimensionCatalogDataItem
import sh.liaison.core.contract.GetRoleData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.ListAdminUsersDataItem
import sh.liaison.core.contract.ListDocumentTemplateRulesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListOrgExportsDataItem

/**
 * The admin core in shapes Swift reads without default arguments, generics or the JSON
 * types crossing: section visibility from plain scopes, status chips, the capability groups,
 * a person's effective scopes and dimension grants, export and import rows, the credits card,
 * rule drafts in and out. Android reads the Kotlin types directly and does not need it.
 */
object SwiftAdmin {
    fun sections(scopes: List<String>): List<AdminSection> = AdminSection.visible(scopes)

    fun rights(scopes: List<String>): AdminRights = AdminRights(scopes)

    fun section(id: String): AdminSection? = AdminSection.ofId(id)

    fun status(row: ListAdminUsersDataItem): UserStatus = UserStatus.of(row.status, row.email)

    fun canReactivate(row: ListAdminUsersDataItem): Boolean = ImportPlaceholder.canReactivate(row)

    fun emptyPeople(): PeoplePage = PeoplePage()

    fun matching(page: PeoplePage, query: String): List<ListAdminUsersDataItem> = page.matching(query)

    fun invite(email: String, roleId: String?): InviteDraft = InviteDraft(email, roleId)

    fun inviteProblem(draft: InviteDraft): InviteProblem? = draft.problem()

    fun capabilityGroups(catalog: List<GetScopeCatalogDataItem>, query: String): List<CapabilityGroup> =
        Capabilities.filter(Capabilities.groups(catalog), query)

    fun grantedCount(group: CapabilityGroup, granted: List<String>): Int = group.grantedCount(granted.toSet())

    fun effectiveScopes(user: GetAdminUserData): List<EffectiveScope> = EffectiveScope.of(user)

    fun userDimensions(user: GetAdminUserData, catalog: List<GetDimensionCatalogDataItem>): List<DimensionGrantRow> = DimensionGrantRow.ofUser(user, catalog)

    fun roleDimensions(role: GetRoleData, catalog: List<GetDimensionCatalogDataItem>): List<DimensionGrantRow> =
        DimensionGrantRow.ofRole(role.dimensionGrants.associate { it.dimensionKey to it.values }, catalog)

    fun exportRow(e: ListOrgExportsDataItem, nowMs: Long): ExportRow = ExportRow.of(e, nowMs)

    fun importRow(run: ListImportsDataItem): ImportRunRow = ImportRunRow.of(run)

    fun credits(b: GetCreditBalanceData, nowMs: Long): CreditsCard? = CreditsCard.of(b, nowMs)

    fun transactionKindKey(type: String): String? = TransactionKind.key(type)

    fun emptyTransactions(): TransactionPages = TransactionPages()

    fun filters(userId: String?, model: String?, type: String?): UsageFilters = UsageFilters(userId, model, type)

    fun ruleDraft(rule: ListDocumentTemplateRulesDataItem?): RuleDraft = rule?.let(RuleDraft::of) ?: RuleDraft()

    fun ruleDraft(name: String, sku: String, countryIso2: String, carrier: String, note: String): RuleDraft = RuleDraft(name, sku, countryIso2, carrier, note)

    /** A rule's conditions as (catalog key, values) pairs; Swift formats each key with its `values`. */
    fun ruleWords(rule: ListDocumentTemplateRulesDataItem): List<RuleWord> = RuleWords.parts(rule).map { RuleWord(it.first, it.second) }

    fun templates(all: List<ListDocumentTemplatesDataItem>): List<ListDocumentTemplatesDataItem> = TemplateList.rows(all)

    fun rulesOf(template: ListDocumentTemplatesDataItem, rules: List<ListDocumentTemplateRulesDataItem>): List<ListDocumentTemplateRulesDataItem> =
        TemplateList.rulesOf(template, rules)
}

/** A rule condition for Swift: its catalog key and the values to put in it. */
data class RuleWord(val key: String, val values: String)
