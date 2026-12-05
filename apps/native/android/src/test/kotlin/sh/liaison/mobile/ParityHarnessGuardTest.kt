// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The add-on parity gate signs in with a session passed as an instrumentation argument (T6.4).
 * That code lives only in the instrumented test APK (src/androidTest), which a release build
 * never compiles: no shipped source set names the arguments or sets the frame probe.
 */
class ParityHarnessGuardTest {
    private val shipped = listOf("src/main", "src/release", "src/benchmark", "src/debug")
    private val harnessOnly = listOf("parityServer", "paritySession", "parityPlan", "AppHostProbe.onOpened =", "walkServer", "walkSession")

    @Test
    fun onlyTheInstrumentedTestApkTakesASessionArgument() {
        val offenders = shipped.map(::File).filter { it.isDirectory }.flatMap { dir ->
            dir.walkTopDown().filter { it.isFile && it.extension in setOf("kt", "java", "xml") }
                .filter { f -> f.readText().let { text -> harnessOnly.any { it in text } } }
                .map { it.path }
                .toList()
        }
        assertEquals(emptyList<String>(), offenders)
        val harness = File("src/androidTest/kotlin/sh/liaison/mobile/parity/ParityGateTest.kt")
        assertTrue("the harness takes the session", harness.isFile && "paritySession" in harness.readText())
    }
}
