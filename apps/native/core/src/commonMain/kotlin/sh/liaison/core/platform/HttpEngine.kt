// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

import io.ktor.client.engine.HttpClientEngine

/**
 * This platform's HTTP engine, with cookies off at the engine (spec Components, P1R-5):
 * NSURLSession with no cookie storage on iOS, OkHttp with `CookieJar.NO_COOKIES` on
 * Android and the JVM. Native mode never sends or keeps a cookie, even when a server
 * sets one.
 */
expect fun platformHttpEngine(): HttpClientEngine
