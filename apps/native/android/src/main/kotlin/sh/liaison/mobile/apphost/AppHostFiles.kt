// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.content.Context
import sh.liaison.core.apphost.BundleCache
import java.io.File

/**
 * What add-on views leave on the device: the copy of a file the host showed, and the add-on
 * bundles per server ([BundleCache]). Both go at sign-out; other servers' bundles go at a
 * server switch (ACS-7, ACS-8).
 */
object AppHostFiles {
    /** The folder of the file a frame's `openFile` last showed (one at a time). */
    fun fileDir(context: Context): File = File(context.cacheDir, "attachments/apphost")

    /** The root of the add-on bundle cache; each server has its own folder ([BundleCache.serverDir]). */
    fun bundleRoot(context: Context): File = File(context.cacheDir, "apphost-bundles")

    /** Sign-out of [origin]: its bundles and any shown file copy go. */
    fun clearServer(context: Context, origin: String) {
        BundleCache.purgeServer(bundleRoot(context).path, origin)
        fileDir(context).deleteRecursively()
    }

    /** Server switch to [origin]: every other server's bundles go. */
    fun keepOnly(context: Context, origin: String?) {
        BundleCache.keepOnly(bundleRoot(context).path, origin)
    }
}
