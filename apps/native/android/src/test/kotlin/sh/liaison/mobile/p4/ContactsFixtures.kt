// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p4

import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetCompanyActivityData
import sh.liaison.core.contract.ListCompaniesDataItem
import sh.liaison.core.contract.ListContactAddressesDataItem
import sh.liaison.core.contract.ListContactGroupMembersDataItem
import sh.liaison.core.contract.ListContactGroupsDataItem
import sh.liaison.core.contract.ListContactsDataItem
import sh.liaison.core.contract.ListPortalPeopleDataItem

/**
 * Server-shaped fixtures for the contacts screens: every body is the shape the API's native
 * contract declares (apps/native/contract/openapi.json), decoded with the generated models.
 * Names are fiction.
 */
object ContactsFixtures {
    fun contactJson(id: String, name: String?, email: String?, company: String? = null, phone: String? = null, automated: Boolean = false, companyId: String? = null) =
        """{"id":"$id","orgId":"o1","handle":"h-$id","name":${name?.let { "\"$it\"" } ?: "null"},"email":${email?.let { "\"$it\"" } ?: "null"},
           "phone":${phone?.let { "\"$it\"" } ?: "null"},"company":${company?.let { "\"$it\"" } ?: "null"},"companyId":${companyId?.let { "\"$it\"" } ?: "null"},
           "isAutomated":$automated,"tags":[],"metadata":{},"createdAt":"2026-10-01T09:00:00Z","updatedAt":"2026-11-20T10:00:00Z"}"""

    fun contactsPage(rows: List<String>, total: Int, page: Int = 1) = """{"data":[${rows.joinToString(",")}],"meta":{"page":$page,"limit":50,"total":$total}}"""

    fun detailJson(id: String, name: String?, email: String?, company: String? = null, companyId: String? = null, basis: String? = null, phone: String? = null) =
        """{"id":"$id","orgId":"o1","handle":"h-$id","name":${name?.let { "\"$it\"" } ?: "null"},"email":${email?.let { "\"$it\"" } ?: "null"},
           "phone":${phone?.let { "\"$it\"" } ?: "null"},"company":${company?.let { "\"$it\"" } ?: "null"},"companyId":${companyId?.let { "\"$it\"" } ?: "null"},
           "lawfulBasis":${basis?.let { "\"$it\"" } ?: "null"},"orgAccess":"editor","aclRoleIds":[],"aclUserIds":[],
           "tags":[],"metadata":{},"createdAt":"2026-10-01T09:00:00Z","updatedAt":"2026-11-20T10:00:00Z"}"""

    fun addressJson(id: String, verified: Boolean = false, stale: Boolean = false) =
        """{"id":"$id","contactId":"c1","role":"delivery","origin":"manual","label":"Studio","name":"Mia Rossi","street1":"12 Harbour Road","postalCode":"75011","city":"Paris","countryIso2":"FR",
           "verified":$verified,"verifiedAt":${if (verified) "\"2026-11-02T10:00:00Z\"" else "null"},"verifiedByName":${if (verified) "\"Ada Lovelace\"" else "null"},"source":${if (verified) "\"email\"" else "null"},
           "staleAt":${if (stale) "\"2026-11-10T10:00:00Z\"" else "null"},"createdAt":"2026-10-01T09:00:00Z","updatedAt":"2026-11-02T10:00:00Z"}"""

    fun addressesJson(canEdit: Boolean, vararg rows: String) = """{"data":[${rows.joinToString(",")}],"meta":{"canEdit":$canEdit}}"""

    const val ACTIVITY_JSON =
        """{"data":{"items":[
          {"id":"m1","source":"mail","title":"Re: Field recorder order","who":"Mia Rossi","at":"2026-11-28T14:05:00Z"},
          {"id":"t1","source":"tickets","title":"Battery drains overnight","who":"Mia Rossi","at":"2026-11-20T09:00:00Z"}
        ],"nextBefore":"2026-11-20T09:00:00Z","unavailable":[]}}"""

    const val ACTIVITY_END_JSON = """{"data":{"items":[{"id":"i1","source":"invoicing","title":"Invoice F-2026-101","at":"2026-10-02T09:00:00Z"}],"unavailable":[{"source":"calendar","label":"Calendar","reason":"timeout"}]}}"""

    fun companyJson(id: String, name: String, people: Int = 3, deal: Boolean = true, orgAccess: String = "editor", mainContactId: String? = "c1") =
        """{"id":"$id","orgId":"o1","handle":"h-$id","name":"$name","domain":"halden.example","peopleCount":$people,"orgAccess":"$orgAccess","aclRoleIds":[],"aclUserIds":[],
           "notSameAs":[],"portalRequireTotp":false,"tags":[],"metadata":{},"mainContactId":${mainContactId?.let { "\"$it\"" } ?: "null"},
           "openDeal":${if (deal) """{"projectId":"p1","taskId":"k1","title":"Studio kit renewal","stage":"Proposal"}""" else "null"},
           "createdAt":"2026-09-01T09:00:00Z","updatedAt":"2026-11-25T10:00:00Z"}"""

    fun companiesPage(rows: List<String>, total: Int, page: Int = 1) = """{"data":[${rows.joinToString(",")}],"meta":{"page":$page,"limit":50,"total":$total}}"""

    const val GROUPS_JSON = """{"data":[{"id":"g1","name":"Dealers","memberCount":12,"createdAt":"2026-09-01T09:00:00Z"},{"id":"g2","name":"Press","memberCount":1,"createdAt":"2026-09-01T09:00:00Z"}]}"""

    const val PORTAL_PEOPLE_JSON =
        """{"data":[{"userId":"pu1","name":"Mia Rossi","email":"mia@halden.example","status":"active","lastSignInAt":"2026-11-27T10:00:00Z","totpEnabled":false,"keepsWhatTheySawBefore":false},
                    {"userId":"pu2","name":"Jon Berg","email":"jon@halden.example","status":"invited","invitedAt":"2026-11-28T10:00:00Z","totpEnabled":false,"keepsWhatTheySawBefore":false}]}"""

    private inline fun <reified T> one(json: String): T = ContractJson.decodeFromString(kotlinx.serialization.json.JsonObject.serializer(), json).let { ContractJson.decodeFromJsonElement(kotlinx.serialization.serializer<T>(), it) }

    fun contact(id: String, name: String?, email: String?, company: String? = null, phone: String? = null, automated: Boolean = false): ListContactsDataItem =
        one(contactJson(id, name, email, company, phone, automated))

    fun detail(id: String, name: String?, email: String?, company: String? = null, companyId: String? = null, basis: String? = null, phone: String? = null): ListContactGroupMembersDataItem =
        one(detailJson(id, name, email, company, companyId, basis, phone))

    fun address(id: String, verified: Boolean = false, stale: Boolean = false): ListContactAddressesDataItem = one(addressJson(id, verified, stale))

    fun company(id: String, name: String, people: Int = 3, deal: Boolean = true): ListCompaniesDataItem = one(companyJson(id, name, people, deal))

    val groups: List<ListContactGroupsDataItem> =
        ContractJson.decodeFromString(kotlinx.serialization.json.JsonObject.serializer(), GROUPS_JSON)["data"]!!.let { ContractJson.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(ListContactGroupsDataItem.serializer()), it) }

    val activity: GetCompanyActivityData =
        ContractJson.decodeFromString(kotlinx.serialization.json.JsonObject.serializer(), ACTIVITY_JSON)["data"]!!.let { ContractJson.decodeFromJsonElement(GetCompanyActivityData.serializer(), it) }

    val portalPeople: List<ListPortalPeopleDataItem> =
        ContractJson.decodeFromString(kotlinx.serialization.json.JsonObject.serializer(), PORTAL_PEOPLE_JSON)["data"]!!.let { ContractJson.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(ListPortalPeopleDataItem.serializer()), it) }
}
