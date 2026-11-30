// SPDX-License-Identifier: FSL-1.1-ALv2
// The native apps: the shared Kotlin Multiplatform core and the Android app.
// The iOS app is the Xcode project in ios/, which builds :core through Gradle.
rootProject.name = "liaison-native"

pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // The LiveKit Android SDK's one JitPack dependency (its audio routing
        // library, for :calls). Exclusive: nothing else may resolve from JitPack.
        exclusiveContent {
            forRepository { maven("https://jitpack.io") }
            filter { includeGroup("com.github.davidliu") }
        }
    }
}

include(":core", ":android", ":calls")
// The Android call engine (spec C5, D40): a plain Android library, no Capacitor.
project(":calls").projectDir = file("android-calls")
