// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contacts

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json

/** The company page's duplicate panel and "Merge with…" (web CompanyDetail + company-store). */
class CompanyDuplicatesTest {
    private fun c(id: String, deal: Boolean = false, people: Long = 0, created: String = "2026-01-01T00:00:00Z") =
        MergeCandidate(id, "Co $id", null, deal, people, created)

    @Test
    fun theMergeKeepsTheEstablishedCompany() {
        // An open deal wins, then more people, then the older one; unknown other: this page's company.
        assertEquals("b", CompanyMerge.survivor(c("a", people = 9), c("b", deal = true)).id)
        assertEquals("a", CompanyMerge.survivor(c("a", people = 3), c("b", people = 2)).id)
        assertEquals("b", CompanyMerge.survivor(c("a", created = "2026-03-01T00:00:00Z"), c("b", created = "2026-02-01T00:00:00Z")).id)
        assertEquals("a", CompanyMerge.survivor(c("a"), c("b")).id)
        assertEquals("a", CompanyMerge.survivor(c("a"), null).id)
    }

    @Test
    fun clustersBecomePairsAndForgetDropsOne() {
        val pairs = CompanyMerge.pairs(
            kotlinx.serialization.json.Json.parseToJsonElement(
                """{"clusters":[{"ids":["a","b"],"names":["Acme","ACME SA"],"signal":"same_name"},{"ids":["a","c"],"names":["Acme","Acme Corp"],"signal":"same_domain"}],"scannedCount":3}""",
            ),
        )
        assertEquals(listOf("b", "c"), pairs["a"]!!.map { it.id })
        assertEquals(CompanyDuplicate("a", "Acme", DuplicateSignal.SAME_NAME), pairs["b"]!!.single())
        assertEquals("contacts.companies.duplicateSameDomain", pairs["c"]!!.single().signal.reasonKey)
        val left = CompanyMerge.forget(pairs, "a", "b")
        assertEquals(listOf("c"), left["a"]!!.map { it.id })
        assertTrue("b" !in left)
    }

    @Test
    fun keepApartMergeAndSearchUseTheContractRoutes() = runTest {
        val server = FakeServer { s ->
            when {
                s.path.endsWith("companies_merge") -> json("""{"data":{"blocked":{"approvalRequestId":"ap1"}}}""")
                s.path.endsWith("companies_mark_not_same") -> json("""{"data":{"ok":true}}""")
                s.path.endsWith("companies_find_duplicates") -> json("""{"data":{"clusters":[],"scannedCount":0}}""")
                else -> json("""{"data":[],"meta":{"total":0,"page":1,"limit":8}}""")
            }
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val client = CompanyDuplicatesClient(api)
        assertEquals(emptyMap(), client.find())
        assertEquals(CompanyWrite.Done, client.markNotSame("a", "b", undo = true))
        val kept = server.seen.last()
        assertEquals("/api/app-tools/contacts/companies_mark_not_same", kept.path)
        val params = kept.json["params"]!!.jsonObject
        assertEquals("a", params["aId"]!!.jsonPrimitive.content)
        assertTrue(params["undo"]!!.jsonPrimitive.boolean)
        assertEquals(CompanyWrite.Pending("ap1"), client.merge("b", "a"))
        assertEquals("b", server.seen.last().json["params"]!!.jsonObject["sourceId"]!!.jsonPrimitive.content)
        assertEquals(emptyList(), client.search("  ", "a"))
        client.search("acme", "a")
        assertEquals("/api/contacts/companies", server.seen.last().path)
    }
}
