// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.platform

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent

/**
 * Web pages of a workspace host opened in the browser, never back in this app: the app is
 * the verified handler of `*.liaison.sh` links, so an intent left to the system would come
 * straight back here (a loop). The intent names a browser package: a Custom Tabs browser
 * when there is one, else any other app that opens web pages.
 */
object BrowserPages {
    fun open(context: Context, url: String): Boolean {
        val uri = Uri.parse(url)
        val browser = browserPackage(context) ?: return false
        return try {
            if (CustomTabsClient.getPackageName(context, listOf(browser), true) == browser) {
                val tab = CustomTabsIntent.Builder().setShowTitle(true).build()
                tab.intent.setPackage(browser)
                tab.launchUrl(context, uri)
            } else {
                context.startActivity(Intent(Intent.ACTION_VIEW, uri).setPackage(browser).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }

    /** The default browser (or the first one) that is not this app. */
    private fun browserPackage(context: Context): String? {
        val probe = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/")).addCategory(Intent.CATEGORY_BROWSABLE)
        val pm = context.packageManager
        val own = context.packageName
        val preferred = pm.resolveActivity(probe, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
        if (preferred != null && preferred != own && preferred != "android") return preferred
        return pm.queryIntentActivities(probe, PackageManager.MATCH_ALL).map { it.activityInfo.packageName }.firstOrNull { it != own }
    }
}
