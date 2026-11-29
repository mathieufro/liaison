// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.driver.native.NativeSqliteDriver
import sh.liaison.core.cache.db.LiaisonDb

/** The cache on iOS: a SQLite file in the app's own container (never the shared group). */
class IosCacheDriverFactory(private val name: String = CACHE_DATABASE_NAME) : CacheDriverFactory {
    override fun create(): SqlDriver = NativeSqliteDriver(LiaisonDb.Schema, name)
}
