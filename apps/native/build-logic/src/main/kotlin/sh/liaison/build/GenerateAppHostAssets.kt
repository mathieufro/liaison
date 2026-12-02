// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.build

import java.io.File
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations

/**
 * Builds the add-on container's web assets into [outputDir]/apphost (app-host.html, app-host.js,
 * app-frame.html) with `bun scripts/build-app-frame.ts --native-host` run in apps/web. Bun comes
 * from `$BUN` or the PATH; without it the build fails and says so (the files are not in git).
 */
@CacheableTask
abstract class GenerateAppHostAssets : DefaultTask() {
    /** apps/web (the script's working directory). */
    @get:Internal
    abstract val webDir: DirectoryProperty

    /** apps/web/src/app-frame: the host page, the frame runtime and the protocol. */
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val frameSources: DirectoryProperty

    /** packages/shared/src: the frame document and its policy. */
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sharedSources: DirectoryProperty

    /**
     * What the frame stylesheet compiled into app-host.js reads: the web app's CSS and every
     * source Tailwind scans for class names (apps/web/src/styles/theme.css `@source`).
     */
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val styleSources: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @get:Inject
    abstract val exec: ExecOperations

    @TaskAction
    fun generate() {
        val out = outputDir.get().asFile
        out.deleteRecursively()
        val bun = System.getenv("BUN")?.takeIf { it.isNotBlank() } ?: "bun"
        try {
            exec.exec {
                workingDir = webDir.get().asFile
                commandLine(bun, "scripts/build-app-frame.ts", "--native-host", File(out, "apphost").path)
            }
        } catch (e: Exception) {
            throw IllegalStateException("The add-on container assets need Bun (set BUN or put bun on the PATH): ${e.message}", e)
        }
        for (name in listOf("app-host.html", "app-host.js", "app-frame.html")) {
            check(File(out, "apphost/$name").isFile) { "build-app-frame.ts --native-host did not write $name" }
        }
    }
}
