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
    }
}

include(":core", ":android")
