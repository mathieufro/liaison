// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.build

import groovy.json.JsonSlurper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

class NativeStringsTest {
    private val dicts: Dicts = mapOf(
        "en" to mapOf(
            "native" to mapOf(
                "greet" to "Hello {{name}}, welcome to {{org}}",
                "plain" to "Don't panic & <relax>",
                "percent" to "{{n}} % done",
                "files_one" to "{{n}} file from {{who}}",
                "files_other" to "{{n}} files from {{who}}",
                "camera" to "Camera use",
            ),
        ),
        "fr" to mapOf(
            "native" to mapOf(
                "greet" to "{{org}} vous souhaite la bienvenue, {{name}}",
                "plain" to "Pas d'inquiétude & <détente>",
                "percent" to "{{n}} % fait",
                "files_one" to "{{n}} fichier de {{who}}",
                "files_other" to "{{n}} fichiers de {{who}}",
                "camera" to "Utilisation de l'appareil photo",
            ),
        ),
    )
    private val manifest = NativeStrings.Manifest(
        keys = listOf("native.greet", "native.plain", "native.percent", "native.files"),
        infoPlist = mapOf("NSCameraUsageDescription" to "native.camera"),
    )

    @Suppress("UNCHECKED_CAST")
    private fun json(text: String) = JsonSlurper().parseText(text) as Map<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun Any?.at(vararg path: String): Any? = path.fold(this) { node, p -> (node as Map<String, Any?>)[p] }

    private fun assertThrows(pattern: String, block: () -> Unit) {
        try {
            block()
            fail("expected a failure matching $pattern")
        } catch (e: IllegalStateException) {
            assertTrue(e.message, e.message!!.contains(pattern))
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message, e.message!!.contains(pattern))
        }
    }

    @Test
    fun numbersParamsByFirstAppearanceInEnglishOnBothPlatforms() {
        val order = listOf("name", "org")
        assertEquals("Hello %1\$@, welcome to %2\$@", NativeStrings.toPlatformFormat("Hello {{name}}, welcome to {{org}}", order, ios = true))
        assertEquals("%2\$s vous souhaite la bienvenue, %1\$s", NativeStrings.toPlatformFormat("{{org}} vous souhaite la bienvenue, {{name}}", order, ios = false))
    }

    @Test
    fun formatsThePluralCountAsAnIntegerAndDoublesAPercentWithArgs() {
        assertEquals("%1\$lld %% done", NativeStrings.toPlatformFormat("{{n}} % done", listOf("n"), ios = true, countParam = "n"))
        assertEquals("%1\$d %% done", NativeStrings.toPlatformFormat("{{n}} % done", listOf("n"), ios = false, countParam = "n"))
        assertEquals("100 % sure", NativeStrings.toPlatformFormat("100 % sure", emptyList(), ios = true))
    }

    @Test
    fun refusesFrenchPlaceholdersThatDifferFromEnglish() {
        val bad = mapOf("en" to mapOf("native" to mapOf("greet" to "Hello {{name}}")), "fr" to mapOf("native" to mapOf("greet" to "Bonjour {{nom}}")))
        assertThrows("nom") { NativeStrings.build(NativeStrings.Manifest(listOf("native.greet"), emptyMap()), bad) }
    }

    @Test
    fun refusesAKeyMissingInFrench() {
        val bad = mapOf("en" to mapOf("native" to mapOf("greet" to "Hello")), "fr" to mapOf("native" to emptyMap<String, Any?>()))
        assertThrows("native.greet: missing in fr") { NativeStrings.build(NativeStrings.Manifest(listOf("native.greet"), emptyMap()), bad) }
    }

    @Test
    fun escapesForAndroid() {
        assertEquals("Don\\'t \\\"go\\\" &amp; &lt;x&gt;", NativeStrings.escapeAndroid("Don't \"go\" & <x>"))
        assertEquals("\\@home", NativeStrings.escapeAndroid("@home"))
        assertEquals("\\?why", NativeStrings.escapeAndroid("?why"))
        assertEquals("a\\\\b\\nc", NativeStrings.escapeAndroid("a\\b\nc"))
        assertEquals("native_onboarding_addressPrompt", NativeStrings.androidName("native.onboarding.addressPrompt"))
        assertEquals("cloud_billing_x", NativeStrings.androidName("cloud-billing.x"))
    }

    @Test
    fun writesEscapedValuesAndPluralsIntoStringsXml() {
        val fr = NativeStrings.build(manifest, dicts).androidFr
        assertTrue(fr.contains("""<string name="native_plain">Pas d\'inquiétude &amp; &lt;détente&gt;</string>"""))
        assertTrue(fr.contains("""<string name="native_greet">%2${'$'}s vous souhaite la bienvenue, %1${'$'}s</string>"""))
        assertTrue(fr.contains("""<plurals name="native_files">"""))
        assertTrue(fr.contains("""<item quantity="one">%1${'$'}d fichier de %2${'$'}s</item>"""))
        assertTrue(fr.contains("""<item quantity="other">%1${'$'}d fichiers de %2${'$'}s</item>"""))
    }

    @Test
    fun mapsPluralsToXcstringsVariations() {
        val cat = json(NativeStrings.build(manifest, dicts).localizable)
        val plural = cat.at("strings", "native.files", "localizations", "fr", "variations", "plural")
        assertEquals("%1\$lld fichier de %2\$@", plural.at("one", "stringUnit", "value"))
        assertEquals("%1\$lld fichiers de %2\$@", plural.at("other", "stringUnit", "value"))
    }

    @Test
    fun putsUsageDescriptionsInInfoPlistUnderThePlistKey() {
        val out = NativeStrings.build(manifest, dicts)
        val info = json(out.infoPlist)
        assertEquals("en", info["sourceLanguage"])
        assertEquals("Utilisation de l'appareil photo", info.at("strings", "NSCameraUsageDescription", "localizations", "fr", "stringUnit", "value"))
        assertFalse(out.androidEn.contains("Camera use"))
    }

    @Test
    fun refusesAKeyMissingFromEnglish() {
        assertThrows("native.nope") { NativeStrings.build(NativeStrings.Manifest(listOf("native.nope"), emptyMap()), dicts) }
    }

    @Test
    fun leavesAndroidOnlyKeysOutOfTheIosCatalogOnly() {
        val out = NativeStrings.build(manifest.copy(androidOnly = listOf("native.plain")), dicts)
        assertNull(json(out.localizable).at("strings", "native.plain"))
        assertTrue(json(out.localizable).at("strings", "native.greet") != null)
        assertTrue(out.androidEn.contains("""<string name="native_plain">"""))
        val all = NativeStrings.build(manifest.copy(androidOnly = listOf("native.")), dicts)
        assertEquals(emptyMap<String, Any?>(), json(all.localizable)["strings"])
        assertFalse(NativeStrings.isAndroidOnly("native.signupLater", listOf("native.signup.")))
        assertTrue(NativeStrings.isAndroidOnly("native.signup.later", listOf("native.signup.")))
    }

    @Test
    fun refusesAnAndroidOnlyEntryThatMatchesNoKey() {
        assertThrows("native.elsewhere") { NativeStrings.build(manifest.copy(androidOnly = listOf("native.elsewhere")), dicts) }
        assertThrows("native.signup.") { NativeStrings.build(manifest.copy(androidOnly = listOf("native.signup.")), dicts) }
    }

    @Test
    fun writesXcodeCatalogJsonWithJavascriptEscaping() {
        val d = mapOf(
            "en" to mapOf("native" to mapOf("q" to "Say \"hi\"\n\\ / é \u0001")),
            "fr" to mapOf("native" to mapOf("q" to "x")),
        )
        val text = NativeStrings.build(NativeStrings.Manifest(listOf("native.q"), emptyMap()), d).localizable
        assertTrue(text, text.contains("\"value\" : \"Say \\\"hi\\\"\\n\\\\ / é \\u0001\""))
        assertTrue(text.startsWith("{\n  \"sourceLanguage\" : \"en\",\n  \"strings\" : {\n    \"native.q\" : {"))
        assertTrue(text.endsWith("  \"version\" : \"1.0\"\n}\n"))
    }

    /** The repo's own sources build, and the Android-only families stay out of iOS. */
    @Test
    fun theReposOwnCatalogsBuild() {
        val native = File(System.getProperty("liaison.nativeDir") ?: "..")
        val manifest = NativeStrings.loadManifest(File(native, "strings/keys.json"))
        val out = NativeStrings.build(manifest, NativeStrings.loadDicts(File(native, "../../packages/shared/src/i18n/locales"), manifest))
        @Suppress("UNCHECKED_CAST")
        val catalog = (json(out.localizable)["strings"] as Map<String, Any?>).keys
        for (family in listOf("native.signup.", "native.push.android.")) {
            assertTrue(family, family in manifest.androidOnly)
            assertTrue(manifest.keys.any { it.startsWith(family) })
            assertTrue(catalog.none { it.startsWith(family) })
        }
        assertEquals(manifest.keys.filterNot { NativeStrings.isAndroidOnly(it, manifest.androidOnly) }.sorted(), catalog.sorted())
    }
}
