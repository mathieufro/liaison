// SPDX-License-Identifier: FSL-1.1-ALv2
// The performance budget harness (S21, T2.12): Macrobenchmark tests that install the app's
// `benchmark` build (seeded stand-in server, JankStats on) on an emulator or a device and
// measure cold start to Home, the 500-message fling and memory after a 20-screen walk.
// Never part of CI: `bun scripts/native-perf.ts --android` runs it and checks the budgets.
plugins {
    alias(libs.plugins.android.test)
}

android {
    namespace = "sh.liaison.benchmark"
    compileSdk = libs.versions.android.compileSdk.get().toInt()

    defaultConfig {
        minSdk = libs.versions.android.minSdk.get().toInt()
        targetSdk = libs.versions.android.targetSdk.get().toInt()
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // An emulator is the walk set's Android device (S21): its numbers are indicative,
        // the device run at the walk is the one that counts. Emulator and an unlocked
        // clock are reported in the results' environment, not hidden.
        testInstrumentationRunnerArguments["androidx.benchmark.suppressErrors"] = "EMULATOR,LOW-BATTERY,UNLOCKED"
    }

    buildTypes {
        // Matches the app's build type of the same name.
        create("benchmark") {
            isDebuggable = true
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
        }
    }

    targetProjectPath = ":android"
    experimentalProperties["android.experimental.self-instrumenting"] = true

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

kotlin {
    jvmToolchain(21)
}

// Only the `benchmark` variant: the app's other builds are not what is measured.
androidComponents {
    beforeVariants(selector().all()) { variant ->
        variant.enable = variant.buildType == "benchmark"
    }
}

dependencies {
    implementation(libs.androidx.benchmark.macro.junit4)
    implementation(libs.androidx.test.ext.junit)
    implementation(libs.androidx.test.uiautomator)
}
