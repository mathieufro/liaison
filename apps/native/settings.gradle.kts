// SPDX-License-Identifier: FSL-1.1-ALv2
// The native apps: the shared Kotlin Multiplatform core and the Android app.
// The iOS app is the Xcode project in ios/, which builds :core through Gradle.
rootProject.name = "liaison-native"

pluginManagement {
    // The string catalog generator both apps build with (build-logic/, plugin liaison.native-strings).
    includeBuild("build-logic")
    repositories {
        google()
        // Google's mirror of Maven Central first: CI runners get 429 Too Many Requests from
        // repo.maven.apache.org on large artifacts (the Robolectric native runtime). Same
        // artifacts; anything it lacks falls through to Maven Central below.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Google's mirror of Maven Central first: CI runners get 429 Too Many Requests from
        // repo.maven.apache.org on large artifacts (the Robolectric native runtime). Same
        // artifacts; anything it lacks falls through to Maven Central below.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
        // The LiveKit Android SDK's one JitPack dependency (its audio routing
        // library, for :calls). Exclusive: nothing else may resolve from JitPack.
        exclusiveContent {
            forRepository { maven("https://jitpack.io") }
            filter { includeGroup("com.github.davidliu") }
        }
    }
}

include(":core", ":android", ":calls", ":benchmark")
// The Android call engine (spec C5, D40): a plain Android library, no Capacitor.
project(":calls").projectDir = file("android-calls")
// The performance budget harness (S21, T2.12): Macrobenchmark against the app's `benchmark`
// build on an emulator or a device. Never part of CI; scripts/native-perf.ts runs it.
project(":benchmark").projectDir = file("android-benchmark")
