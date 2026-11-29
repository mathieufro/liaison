// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import android.content.Context
import java.io.File
import app.cash.sqldelight.driver.android.AndroidSqliteDriver
import app.cash.sqldelight.db.SqlDriver
import sh.liaison.core.cache.db.LiaisonDb

/**
 * The cache on Android: a SQLite file in the app's no-backup directory
 * (`Context.noBackupFilesDir`, opened by absolute path; `databases/` would be backed up
 * and moved by device-to-device transfer). The app's `dataExtractionRules` exclude every
 * domain too (S11, S17): message text never leaves the device.
 */
class AndroidCacheDriverFactory(
    private val context: Context,
    private val name: String = CACHE_DATABASE_NAME,
) : CacheDriverFactory {
    override fun create(): SqlDriver =
        AndroidSqliteDriver(LiaisonDb.Schema, context.applicationContext, cacheDatabaseFile(context.applicationContext.noBackupFilesDir, name).absolutePath)
}

/** Where the cache database lives: [name] in the no-backup directory. */
fun cacheDatabaseFile(noBackupDir: File, name: String = CACHE_DATABASE_NAME): File = File(noBackupDir, name)
