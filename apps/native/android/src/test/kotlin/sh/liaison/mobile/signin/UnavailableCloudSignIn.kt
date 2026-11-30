// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import sh.liaison.core.cloud.CloudSignInException

/** A Cloud that never answers: every call is offline. */
object UnavailableCloudSignIn : CloudSignIn {
    override suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent =
        throw CloudSignInException.Offline(null)

    override suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified =
        throw CloudSignInException.Offline(null)

    override suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken =
        throw CloudSignInException.Offline(null)
}
