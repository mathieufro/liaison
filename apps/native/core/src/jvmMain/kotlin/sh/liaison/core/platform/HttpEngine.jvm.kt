// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.platform

import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.okhttp.OkHttp
import okhttp3.CookieJar
import okhttp3.OkHttpClient

/** The OkHttp client the engine wraps: no cookie jar, no redirects. */
internal fun nativeOkHttpClient(): OkHttpClient =
    OkHttpClient.Builder()
        .cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

actual fun platformHttpEngine(): HttpClientEngine = OkHttp.create { preconfigured = nativeOkHttpClient() }
