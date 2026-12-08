// SPDX-License-Identifier: FSL-1.1-ALv2
// The shared core: plain Kotlin the Android app depends on and the iOS app links
// as the LiaisonCore framework (SKIE shapes its Swift API). Public APIs stay
// Objective-C export friendly, so SKIE can be dropped for Swift Export later.
plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.skie)
    alias(libs.plugins.sqldelight)
}

kotlin {
    jvmToolchain(21)

    androidLibrary {
        namespace = "sh.liaison.core"
        compileSdk = libs.versions.android.compileSdk.get().toInt()
        minSdk = libs.versions.android.minSdk.get().toInt()
    }

    jvm()

    listOf(iosArm64(), iosSimulatorArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "LiaisonCore"
        }
    }

    compilerOptions {
        optIn.add("kotlin.uuid.ExperimentalUuidApi")
        optIn.add("kotlin.concurrent.atomics.ExperimentalAtomicApi")
    }

    sourceSets {
        commonMain.dependencies {
            api(libs.kotlinx.serialization.json)
            api(libs.kotlinx.coroutines.core)
            api(libs.ktor.client.core)
            implementation(libs.ktor.client.websockets)
            implementation(libs.sqldelight.runtime)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.kotlinx.coroutines.test)
            implementation(libs.ktor.client.mock)
        }
        // Each platform's HTTP engine (platform/HttpEngine.*.kt): OkHttp on Android and
        // on the JVM the tests run on, NSURLSession (Darwin) on iOS. Cookies are off in
        // every engine: native mode never uses them.
        // The mailbox crypto provider (JcaMailboxCrypto) is one source file compiled into
        // both JCA targets, so the vectors the JVM tests check run the code the phone runs.
        androidMain {
            kotlin.srcDir("src/jcaShared/kotlin")
        }
        jvmMain {
            kotlin.srcDir("src/jcaShared/kotlin")
        }
        androidMain.dependencies {
            implementation(libs.tink.android)
            implementation(libs.ktor.client.okhttp)
            implementation(libs.okhttp.get().module.toString()) { version { strictly(libs.versions.okhttp.get()) } }
            implementation(libs.androidx.datastore.preferences)
            implementation(libs.sqldelight.android.driver)
        }
        jvmMain.dependencies {
            implementation(libs.tink.android)
            implementation(libs.ktor.client.okhttp)
            // The same OkHttp as on the phone (androidMain): the benchmark build's tested-APK
            // graph reaches this variant beside :calls' strict pin, and two versions cannot meet.
            implementation(libs.okhttp.get().module.toString()) { version { strictly(libs.versions.okhttp.get()) } }
            // The JVM target runs the tests: an in-memory SQLite (JDBC) driver for the cache.
            implementation(libs.sqldelight.sqlite.driver)
        }
        jvmTest.dependencies {
            implementation(libs.ktor.server.cio)
            implementation(libs.ktor.server.websockets)
        }
        iosMain.dependencies {
            implementation(libs.ktor.client.darwin)
            implementation(libs.sqldelight.native.driver)
        }
    }
}

// The offline cache (spec S17): one SQLite database per install, every row keyed by
// server origin + orgId + signed-in user (cache/LiaisonCache.kt). Schema in src/commonMain/sqldelight.
sqldelight {
    databases {
        create("LiaisonDb") {
            packageName.set("sh.liaison.core.cache.db")
        }
    }
}

/**
 * The `group:module` of every component a configuration resolves to, one per line: the
 * licences guard compares them with apps/native/licences/licences.json.
 */
abstract class LicenceModules : DefaultTask() {
    @get:Input
    abstract val root: Property<org.gradle.api.artifacts.result.ResolvedComponentResult>

    @get:OutputFile
    abstract val output: RegularFileProperty

    @TaskAction
    fun write() {
        val seen = mutableSetOf<org.gradle.api.artifacts.component.ComponentIdentifier>()
        val modules = sortedSetOf<String>()
        val queue = ArrayDeque(listOf(root.get()))
        while (queue.isNotEmpty()) {
            val component = queue.removeFirst()
            if (!seen.add(component.id)) continue
            (component.id as? org.gradle.api.artifacts.component.ModuleComponentIdentifier)?.let { modules += "${it.group}:${it.module}" }
            component.dependencies.filterIsInstance<org.gradle.api.artifacts.result.ResolvedDependencyResult>().forEach { queue += it.selected }
        }
        output.get().asFile.apply { parentFile.mkdirs() }.writeText(modules.joinToString("\n", postfix = "\n"))
    }
}

// The klibs the iOS framework links, for LicencesGuardTest (every one must be listed).
val iosLicenceModules = tasks.register<LicenceModules>("iosLicenceModules") {
    root.set(configurations.named("iosArm64CompileKlibraries").flatMap { it.incoming.resolutionResult.rootComponent })
    output.set(layout.buildDirectory.file("licences/ios-modules.txt"))
}
val iosLicenceModulesPath: String = layout.buildDirectory.file("licences/ios-modules.txt").get().asFile.absolutePath
tasks.named<Test>("jvmTest") {
    dependsOn(iosLicenceModules)
    systemProperty("liaison.iosLicenceModules", iosLicenceModulesPath)
    // The shared mailbox crypto vectors (generated from the web code; iOS reads the same file).
    systemProperty("liaison.mailboxVectors", layout.projectDirectory.file("src/commonTest/resources/mailbox-crypto-vectors.json").asFile.absolutePath)
    // The other direction: a setup made by the NATIVE code, which the web code opens in
    // apps/web/src/modules/mailbox/native-enrollment-vectors.test.ts. Rewritten only with
    // -Pliaison.writeNativeEnrollment (fresh keys); every run re-opens the committed file.
    systemProperty("liaison.nativeEnrollment", layout.projectDirectory.file("src/commonTest/resources/mailbox-native-enrollment.json").asFile.absolutePath)
    if (project.hasProperty("liaison.writeNativeEnrollment")) systemProperty("liaison.writeNativeEnrollment", "1")
}
