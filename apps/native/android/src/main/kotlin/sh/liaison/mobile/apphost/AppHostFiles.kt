// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.content.Context
import sh.liaison.core.apphost.AppHostStorage
import sh.liaison.core.apphost.BundleCache
import java.io.File

/**
 * What add-on views leave on the device: the copy of a file the host showed, the add-on
 * bundles per server ([BundleCache]) and the add-ons' own stores ([AppHostStorage]). All go at
 * sign-out; other servers' bundles and stores go at a server switch (ACS-7, ACS-8).
 */
object AppHostFiles {
    /** The folder of the file a frame's `openFile` last showed (one at a time). */
    fun fileDir(context: Context): File = File(context.cacheDir, "attachments/apphost")

    /** The root of the add-on bundle cache; each server has its own folder ([BundleCache.serverDir]). */
    fun bundleRoot(context: Context): File = File(context.cacheDir, "apphost-bundles")

    /** The root of the add-ons' own stores on this device ([AppHostStorage], host API 1.6 `storage`). */
    fun storageRoot(context: Context): File = File(context.noBackupFilesDir, "apphost-storage")

    /** The store of one person in one org of [origin]'s add-ons. */
    fun storage(context: Context, origin: String, orgId: String, userId: String): AppHostStorage =
        AppHostStorage(storageRoot(context).path, origin, orgId, userId)

    /** Sign-out of [origin]: its bundles, its add-ons' stores and any shown file copy go. */
    fun clearServer(context: Context, origin: String) {
        BundleCache.purgeServer(bundleRoot(context).path, origin)
        AppHostStorage.purgeServer(storageRoot(context).path, origin)
        fileDir(context).deleteRecursively()
    }

    /** Server switch to [origin]: every other server's bundles and add-on stores go. */
    fun keepOnly(context: Context, origin: String?) {
        BundleCache.keepOnly(bundleRoot(context).path, origin)
        AppHostStorage.keepOnly(storageRoot(context).path, origin)
    }
}
