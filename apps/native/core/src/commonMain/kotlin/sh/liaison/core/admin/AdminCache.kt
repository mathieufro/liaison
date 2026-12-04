// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.GetAdminUserData
import sh.liaison.core.contract.GetCreditBalanceData
import sh.liaison.core.contract.GetOrgData
import sh.liaison.core.contract.GetOrgUsageData
import sh.liaison.core.contract.GetRoleData
import sh.liaison.core.contract.GetVersionCheckData
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.ListImportsDataItem
import sh.liaison.core.contract.ListOrgExportsDataItem
import sh.liaison.core.contract.ListRolesDataItem
import sh.liaison.core.server.SessionScope

/** A cached admin read and whether it is stale (offline, or older than the cache's max age). */
data class CachedAdmin<T>(val value: T, val stale: Boolean)

private val AdminJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
}

/**
 * The admin screens' offline copies (S17): what was last read of each list and detail,
 * read-only while offline (every write refuses). One snapshot per part in the core cache,
 * per server, org and person, wiped with every other row at sign-out or a server switch.
 * Download links, previews and secrets are never kept.
 */
class AdminCache(private val cache: LiaisonCache, private val scope: SessionScope) {
    fun people(view: UsersView) = read("admin:people:${view.name}", PeoplePage.serializer())

    fun putPeople(view: UsersView, v: PeoplePage) = write("admin:people:${view.name}", v, PeoplePage.serializer())

    fun person(id: String) = read("admin:person:$id", GetAdminUserData.serializer())

    fun putPerson(v: GetAdminUserData) = write("admin:person:${v.id}", v, GetAdminUserData.serializer())

    fun roles() = read("admin:roles", ListSerializer(ListRolesDataItem.serializer()))

    fun putRoles(v: List<ListRolesDataItem>) = write("admin:roles", v, ListSerializer(ListRolesDataItem.serializer()))

    fun role(id: String) = read("admin:role:$id", GetRoleData.serializer())

    fun putRole(v: GetRoleData) = write("admin:role:${v.id}", v, GetRoleData.serializer())

    fun org() = read("admin:org", GetOrgData.serializer())

    fun putOrg(v: GetOrgData) = write("admin:org", v, GetOrgData.serializer())

    fun usage() = read("admin:org-usage", GetOrgUsageData.serializer())

    fun putUsage(v: GetOrgUsageData) = write("admin:org-usage", v, GetOrgUsageData.serializer())

    fun exports() = read("admin:exports", ListSerializer(ListOrgExportsDataItem.serializer()))

    fun putExports(v: List<ListOrgExportsDataItem>) = write("admin:exports", v, ListSerializer(ListOrgExportsDataItem.serializer()))

    fun imports() = read("admin:imports", ListSerializer(ListImportsDataItem.serializer()))

    fun putImports(v: List<ListImportsDataItem>) = write("admin:imports", v, ListSerializer(ListImportsDataItem.serializer()))

    fun balance() = read("admin:balance", GetCreditBalanceData.serializer())

    fun putBalance(v: GetCreditBalanceData) = write("admin:balance", v, GetCreditBalanceData.serializer())

    fun version() = read("admin:version", GetVersionCheckData.serializer())

    fun putVersion(v: GetVersionCheckData) = write("admin:version", v, GetVersionCheckData.serializer())

    fun templates() = read("admin:templates", ListSerializer(ListDocumentTemplatesDataItem.serializer()))

    fun putTemplates(v: List<ListDocumentTemplatesDataItem>) = write("admin:templates", v, ListSerializer(ListDocumentTemplatesDataItem.serializer()))

    private fun <T> read(key: String, serializer: KSerializer<T>): CachedAdmin<T>? {
        val row = cache.snapshot(scope, key) ?: return null
        val value = runCatching { AdminJson.decodeFromString(serializer, row.value) }.getOrNull() ?: return null
        return CachedAdmin(value, row.stale)
    }

    private fun <T> write(key: String, value: T, serializer: KSerializer<T>) {
        cache.putSnapshot(scope, key, AdminJson.encodeToString(serializer, value))
    }
}
