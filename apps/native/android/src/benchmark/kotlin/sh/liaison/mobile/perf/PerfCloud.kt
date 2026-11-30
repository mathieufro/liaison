// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.perf

import sh.liaison.core.cloud.CloudSignInException
import sh.liaison.mobile.signin.CloudCodeSent
import sh.liaison.mobile.signin.CloudSignIn
import sh.liaison.mobile.signin.CloudSignInToken
import sh.liaison.mobile.signin.CloudSignup
import sh.liaison.mobile.signin.CloudUnavailableException
import sh.liaison.mobile.signin.CloudVerified
import sh.liaison.mobile.signin.PendingSignup
import sh.liaison.mobile.signin.SignupState

/** The benchmark build starts signed in: Liaison Cloud is never reached (every call is offline). */
internal object PerfCloud {
    val signIn = object : CloudSignIn {
        override suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent = throw CloudSignInException.Offline(null)

        override suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified = throw CloudSignInException.Offline(null)

        override suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken = throw CloudSignInException.Offline(null)
    }

    val signup = object : CloudSignup {
        override suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup = throw CloudUnavailableException()

        override suspend fun verify(signup: PendingSignup, code: String): SignupState = throw CloudUnavailableException()

        override suspend fun resend(signup: PendingSignup, locale: String): SignupState = throw CloudUnavailableException()

        override suspend fun status(signup: PendingSignup): SignupState = throw CloudUnavailableException()

        override suspend fun cancel(signup: PendingSignup) = throw CloudUnavailableException()
    }
}
