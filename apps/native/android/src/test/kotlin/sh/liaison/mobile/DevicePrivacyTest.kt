// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import java.io.File
import java.lang.reflect.Modifier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.cache.CACHE_DATABASE_NAME
import sh.liaison.core.cache.cacheDatabaseFile
import sh.liaison.core.platform.AndroidSecureStore

/** What keeps the session and the cached messages on this device (S11, S17; P1C-9, P1C-10). */
class DevicePrivacyTest {
    private val manifest = File("src/main/AndroidManifest.xml").readText()

    @Test
    fun theManifestNamesDataExtractionRulesAndNoBackup() {
        assertTrue(manifest.contains("android:allowBackup=\"false\""))
        assertTrue(manifest.contains("android:dataExtractionRules=\"@xml/data_extraction_rules\""))
    }

    @Test
    fun androidNineToElevenAutoBackupExcludesEveryDomain() {
        assertTrue(manifest.contains("android:fullBackupContent=\"@xml/backup_rules\""))
        val rules = File("src/main/res/xml/backup_rules.xml").readText()
        for (domain in listOf("root", "file", "database", "sharedpref", "external")) {
            assertTrue("full backup excludes $domain", rules.contains("<exclude domain=\"$domain\" path=\".\" />"))
        }
        assertTrue("nothing is included back", !rules.contains("<include"))
    }

    @Test
    fun predictiveBackIsOn() {
        assertTrue(manifest.contains("android:enableOnBackInvokedCallback=\"true\""))
    }

    @Test
    fun deviceTransferAndCloudBackupExcludeEveryDomain() {
        val rules = File("src/main/res/xml/data_extraction_rules.xml").readText()
        for (section in listOf("cloud-backup", "device-transfer")) {
            val body = rules.substringAfter("<$section>").substringBefore("</$section>")
            for (domain in listOf("root", "file", "database", "sharedpref", "external")) {
                assertTrue("$section excludes $domain", body.contains("<exclude domain=\"$domain\" />"))
            }
        }
    }

    @Test
    fun theCacheDatabaseLivesInTheNoBackupDirectory() {
        assertEquals(File("/data/no_backup", CACHE_DATABASE_NAME), cacheDatabaseFile(File("/data/no_backup")))
    }

    @Test
    fun theSecureStoreKeyIsCreatedUnderALock() {
        val getOrGenerate = AndroidSecureStore::class.java.getDeclaredMethod("secretKey")
        assertTrue("two first writes must not each generate the key", Modifier.isSynchronized(getOrGenerate.modifiers))
    }
}
