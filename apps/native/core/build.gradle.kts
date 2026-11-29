// SPDX-License-Identifier: FSL-1.1-ALv2
// The shared core: plain Kotlin the Android app depends on and the iOS app links
// as the LiaisonCore framework (SKIE shapes its Swift API). Public APIs stay
// Objective-C export friendly, so SKIE can be dropped for Swift Export later.
plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.skie)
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

    sourceSets {
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
    }
}
