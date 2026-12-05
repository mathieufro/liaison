// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import java.io.File
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * The iOS app awaits [ProjectsClient] straight from Swift. Kotlin/Native turns an exception a
 * suspend function does not declare into an abort: one refusal from the server (a 409 when no
 * project uses time and budgets, opening Capacity) closed the app. Every suspend function Swift
 * can call declares the API's failure, so Swift receives it as an error it can show.
 */
class ProjectsClientThrowsTest {
    @Test
    fun everySuspendFunctionSwiftCallsDeclaresTheApiFailure() {
        val lines = File("src/commonMain/kotlin/sh/liaison/core/projects/ProjectsClient.kt").readLines()
        val suspending = lines.indices.filter { i ->
            val l = lines[i].trim()
            l.startsWith("suspend fun ") || l.startsWith("public suspend fun ")
        }
        assertTrue(suspending.size >= 20, "found ${suspending.size} suspend functions")
        val undeclared = suspending.filter { i -> !lines[i - 1].trim().startsWith("@Throws(ApiError::class") }
            .map { lines[it].trim().substringBefore("(") }
        assertTrue(undeclared.isEmpty(), "suspend functions Swift calls without @Throws(ApiError::class, ...): $undeclared")
    }
}
