// SPDX-License-Identifier: FSL-1.1-ALv2
// Build logic of the native apps: the string catalog generator (NativeStrings), which both
// builds run, so the generated catalogs never need committing.
rootProject.name = "build-logic"

dependencyResolutionManagement {
    repositories {
        // Google's mirror of Maven Central first, as in the main build.
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
    versionCatalogs {
        create("libs") { from(files("../gradle/libs.versions.toml")) }
    }
}
