// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

/** The iOS facade adds no rule of its own: bundles come from the bound server only, links go where FramePaths says. */
class SwiftAppHostTest {
    private val origin = "https://liaison.example.com"

    @Test
    fun aBundleIsFetchedFromTheBoundServerOnly() {
        assertEquals("$origin/api/apps/x/1.0.0/ui.js?t=a", SwiftAppHost.bundleUrl(origin, "/api/apps/x/1.0.0/ui.js?t=a"))
        assertEquals("$origin/api/apps/x/ui.js", SwiftAppHost.bundleUrl(origin, "$origin/api/apps/x/ui.js"))
        for (url in listOf("//evil.example/ui.js", "https://evil.example/ui.js", "https://liaison.example.com.evil.example/ui.js", "/\\evil.example", "ui.js", "file:///ui.js")) {
            assertNull(SwiftAppHost.bundleUrl(origin, url), url)
        }
    }

    @Test
    fun aSignedOutClientRefusesBeforeAnyRequest() = runTest {
        val client = SwiftAppHost.signedOutHttpClient(origin, "test")!!
        assertFailsWith<FrameCallException> { client.appRequest("x", "/api/apps/x/items") }
        assertFailsWith<FrameCallException> { client.appRequest("x", "/api/apps/x/../../auth/refresh") }
    }

    @Test
    fun theStandInKernelBindsAnApprovalAsTheCoreReadsIt() = runTest {
        val kernel = SwiftAppHost.kernel(
            object : SwiftAppHostKernelCalls {
                override fun call(method: String, argsText: String, answer: (String?, String?) -> Unit) = when (method) {
                    "getApproval" -> answer("""{"toolName":"x:t","status":"pending","payloadHash":"h","title":"T","lines":["a"]}""", null)
                    else -> answer(null, "no")
                }
            },
        )
        val row = kernel.getApproval("id-1")
        assertEquals(HostApproval("id-1", "x:t", "pending", "h", "T", listOf("a")), row)
        assertFailsWith<FrameCallException> { kernel.fileApp("f") }
    }
}
