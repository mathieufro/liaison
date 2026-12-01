// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import sh.liaison.mobile.MainActivity

/**
 * The only door to the app's call screen from outside the app's UI (the ongoing call's
 * notification, the lock-screen call screen's hand-off), like the push taps' trampoline.
 * Not exported, so only this app can start it: it records the request in memory
 * ([CallScreenRequests]) and brings [MainActivity] forward bare. Another app sending an
 * intent to the exported MainActivity cannot open the call screen (CAL-7).
 */
class CallScreenTapActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CallScreenRequests.request()
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        )
        finish()
    }
}
