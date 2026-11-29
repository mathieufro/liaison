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
        androidMain.dependencies {
            implementation(libs.ktor.client.okhttp)
            implementation(libs.okhttp.get().module.toString()) { version { strictly(libs.versions.okhttp.get()) } }
            implementation(libs.androidx.datastore.preferences)
            implementation(libs.sqldelight.android.driver)
        }
        jvmMain.dependencies {
            implementation(libs.ktor.client.okhttp)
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
