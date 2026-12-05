// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import java.lang.reflect.Modifier
import kotlin.coroutines.Continuation
import kotlin.test.Test
import kotlin.test.assertTrue
import sh.liaison.core.api.ApiError

/**
 * The iOS app awaits [ProjectsClient] straight from Swift. Kotlin/Native turns an exception a
 * suspend function does not declare into an abort: one refusal from the server (a 409 when no
 * project uses time and budgets, opening Capacity) closed the app. Every public suspend
 * function declares the API's failure, so Swift receives it as an error it can show.
 */
class ProjectsClientThrowsTest {
    @Test
    fun everyPublicSuspendFunctionDeclaresTheApiFailure() {
        val suspending = ProjectsClient::class.java.declaredMethods.filter {
            // Public in Kotlin: an `internal` function compiles to a public method whose name carries `$`.
            Modifier.isPublic(it.modifiers) && !it.isSynthetic && '$' !in it.name &&
                it.parameterTypes.lastOrNull() == Continuation::class.java
        }
        assertTrue(suspending.size >= 20, "found ${suspending.size} suspend functions")
        val undeclared = suspending.filter { m -> m.exceptionTypes.none { it == ApiError::class.java } }.map { m -> "${m.name}${m.exceptionTypes.map { it.simpleName }}" }.sorted()
        assertTrue(undeclared.isEmpty(), "suspend functions Swift calls without a declared ApiError: $undeclared")
    }
}
