// SPDX-License-Identifier: FSL-1.1-ALv2
plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.android.test) apply false
    alias(libs.plugins.android.kotlin.multiplatform.library) apply false
    alias(libs.plugins.kotlin.multiplatform) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.skie) apply false
    alias(libs.plugins.sqldelight) apply false
    alias(libs.plugins.roborazzi) apply false
    id("liaison.native-strings")
}

// The iOS String Catalogs, generated at build time (never committed): the Xcode phase
// ios/scripts/compile-strings.sh runs this task, then compiles the catalogs into the bundles.
// The Android app generates its own resources per variant (android/build.gradle.kts).
tasks.register<sh.liaison.build.GenerateNativeStrings>("generateIosStrings") {
    keysManifest.set(layout.projectDirectory.file("strings/keys.json"))
    localesDir.set(layout.projectDirectory.dir("../../packages/shared/src/i18n/locales"))
    iosDir.set(layout.buildDirectory.dir("generated/native-strings/ios"))
}
