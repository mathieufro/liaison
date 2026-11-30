// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.build

import org.gradle.api.DefaultTask
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Optional
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction

/**
 * Writes the native string catalogs (NativeStrings) for one platform or both: the Android
 * resource directories (`values/strings.xml`, `values-fr/strings.xml`) into [androidResDir],
 * the iOS String Catalogs (`Localizable.xcstrings`, `InfoPlist.xcstrings`) into [iosDir].
 */
@CacheableTask
abstract class GenerateNativeStrings : DefaultTask() {
    /** apps/native/strings/keys.json */
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val keysManifest: RegularFileProperty

    /** packages/shared/src/i18n/locales (the `<lang>/<ns>.json` dictionaries). */
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val localesDir: DirectoryProperty

    @get:Optional
    @get:OutputDirectory
    abstract val androidResDir: DirectoryProperty

    @get:Optional
    @get:OutputDirectory
    abstract val iosDir: DirectoryProperty

    @TaskAction
    fun generate() {
        val manifest = NativeStrings.loadManifest(keysManifest.get().asFile)
        val out = NativeStrings.build(manifest, NativeStrings.loadDicts(localesDir.get().asFile, manifest))
        androidResDir.orNull?.asFile?.let { dir ->
            dir.deleteRecursively()
            for (lang in NativeStrings.LANGS) {
                val values = if (lang == "en") "values" else "values-$lang"
                dir.resolve("$values/strings.xml").apply { parentFile.mkdirs() }.writeText(out.android(lang))
            }
        }
        iosDir.orNull?.asFile?.let { dir ->
            dir.deleteRecursively()
            dir.mkdirs()
            dir.resolve("Localizable.xcstrings").writeText(out.localizable)
            dir.resolve("InfoPlist.xcstrings").writeText(out.infoPlist)
        }
    }
}

/**
 * `liaison.native-strings`: puts [GenerateNativeStrings] on the build scripts' classpath. The
 * scripts register the tasks themselves (the root project for iOS, :android per variant).
 */
class NativeStringsPlugin : Plugin<Project> {
    override fun apply(target: Project) = Unit
}
