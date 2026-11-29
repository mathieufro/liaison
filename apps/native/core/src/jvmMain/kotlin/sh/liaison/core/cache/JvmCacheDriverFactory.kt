// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cache

import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import sh.liaison.core.cache.db.LiaisonDb

/** The cache on the JVM (tests, tools): in memory unless [url] names a file. */
class JvmCacheDriverFactory(private val url: String = JdbcSqliteDriver.IN_MEMORY) : CacheDriverFactory {
    override fun create(): SqlDriver = JdbcSqliteDriver(url).also { LiaisonDb.Schema.create(it) }
}
