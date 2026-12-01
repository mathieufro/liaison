// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import platform.Foundation.HTTPShouldHandleCookies
import platform.Foundation.NSHTTPCookieAcceptPolicy
import platform.Foundation.NSMutableURLRequest
import platform.Foundation.NSURL
import platform.Foundation.NSURLRequestReloadIgnoringLocalCacheData
import platform.Foundation.NSURLSessionConfiguration

/** Cookies are off in the iOS engine (P1C-12): the session keeps none, sends none, accepts none. */
class HttpEngineIosTest {
    @Test
    fun theSessionHasNoCookieStorageAndAcceptsNoCookie() {
        val config = NSURLSessionConfiguration.defaultSessionConfiguration
        assertNotNull(config.HTTPCookieStorage, "the default has a store: the test would prove nothing")
        configureNativeSession(config)
        assertNull(config.HTTPCookieStorage)
        assertFalse(config.HTTPShouldSetCookies)
        assertEquals(NSHTTPCookieAcceptPolicy.NSHTTPCookieAcceptPolicyNever, config.HTTPCookieAcceptPolicy)
        // No URL cache: mail bodies, files and proxied images never land in Library/Caches.
        assertNull(config.URLCache)
        assertEquals(NSURLRequestReloadIgnoringLocalCacheData, config.requestCachePolicy)
    }

    @Test
    fun eachRequestOptsOutOfCookies() {
        val request = NSMutableURLRequest(NSURL(string = "https://liaison.example.com/api/users/me"))
        configureNativeRequest(request)
        assertFalse(request.HTTPShouldHandleCookies)
    }

    @Test
    fun theEngineBuilds() {
        platformHttpEngine().close()
    }
}
