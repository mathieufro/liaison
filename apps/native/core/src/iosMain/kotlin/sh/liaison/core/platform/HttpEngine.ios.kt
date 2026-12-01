// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.darwin.Darwin
import platform.Foundation.NSHTTPCookieAcceptPolicy
import platform.Foundation.NSMutableURLRequest
import platform.Foundation.NSURLRequestReloadIgnoringLocalCacheData
import platform.Foundation.NSURLSessionConfiguration
import platform.Foundation.setHTTPShouldHandleCookies

/**
 * NSURLSession with cookies off: no cookie storage, never sets or accepts one, and each
 * request opts out too (`httpShouldSetCookies = false`, `httpCookieStorage = nil`). No URL
 * cache either: an answer (mail bodies, files, proxied images) is never written to the
 * app's cache directory; the app keeps what it caches in its own wiped stores.
 */
actual fun platformHttpEngine(): HttpClientEngine =
    Darwin.create {
        configureSession { configureNativeSession(this) }
        configureRequest { configureNativeRequest(this) }
    }

/** The session settings [platformHttpEngine] applies (tested on the simulator). */
internal fun configureNativeSession(config: NSURLSessionConfiguration) {
    config.HTTPCookieStorage = null
    config.HTTPShouldSetCookies = false
    config.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicy.NSHTTPCookieAcceptPolicyNever
    config.URLCache = null
    config.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData
}

/** The per-request setting [platformHttpEngine] applies. */
internal fun configureNativeRequest(request: NSMutableURLRequest) {
    request.setHTTPShouldHandleCookies(false)
}
