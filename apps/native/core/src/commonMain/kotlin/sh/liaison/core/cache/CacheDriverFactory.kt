// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import app.cash.sqldelight.db.SqlDriver

/** The file name of the cache database (one per install, every server in it). */
const val CACHE_DATABASE_NAME: String = "liaison-cache.db"

/**
 * Opens the SQLite driver the cache runs on: [AndroidCacheDriverFactory] (androidMain),
 * [IosCacheDriverFactory] (iosMain), [JvmCacheDriverFactory] (jvmMain, the tests). The
 * driver creates the schema ([sh.liaison.core.cache.db.LiaisonDb.Schema]) on first open.
 *
 * The file holds message text: the app keeps it out of backups (Android
 * `dataExtractionRules`) and under complete-until-first-unlock file protection on iOS.
 */
fun interface CacheDriverFactory {
    fun create(): SqlDriver
}
