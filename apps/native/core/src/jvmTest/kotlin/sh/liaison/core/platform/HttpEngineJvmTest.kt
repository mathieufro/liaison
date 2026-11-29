// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertSame
import okhttp3.CookieJar

class HttpEngineJvmTest {
    @Test
    fun theOkHttpClientKeepsNoCookiesAndFollowsNoRedirects() {
        val client = nativeOkHttpClient()
        assertSame(CookieJar.NO_COOKIES, client.cookieJar)
        assertFalse(client.followRedirects)
        assertFalse(client.followSslRedirects)
    }
}
