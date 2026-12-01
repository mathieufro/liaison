// SPDX-License-Identifier: FSL-1.1-ALv2
// :calls, the Android call engine (spec C5, D11, D18, D28, D40): the FCM ring
// handoff, the ring as a self-managed system call (androidx core-telecom), the
// full-screen ring or heads-up fallback, the call's foreground service, the
// LiveKit room, the ring poll, and the transcript chunk writer. A plain Android
// library with no Capacitor and no network client of its own: the app injects a
// CallsApi (the KMP core implements it; OkHttpCallsApi is the reference one).
// AGP 9 compiles its Kotlin itself (built-in Kotlin).
plugins {
    alias(libs.plugins.android.library)
}

android {
    namespace = "sh.liaison.calls"
    compileSdk = libs.versions.android.compileSdk.get().toInt()

    defaultConfig {
        minSdk = libs.versions.android.minSdk.get().toInt()
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    // android.util.Log in the recorder's JVM tests answers defaults instead of throwing.
    testOptions { unitTests.isReturnDefaultValues = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    implementation(libs.livekit.android)
    implementation(libs.androidx.core.telecom)
    implementation(libs.androidx.core.ktx)
    implementation(libs.kotlinx.coroutines.android)
    // Held at the shell's OkHttp (see libs.versions.toml): LiveKit would otherwise lift it.
    implementation(libs.okhttp.get().module.toString()) { version { strictly(libs.versions.okhttp.get()) } }
    testImplementation(libs.junit)
    testImplementation(libs.mockwebserver3)
    testImplementation(libs.kotlinx.coroutines.test)
    // The real org.json in the JVM tests (android.jar only stubs it).
    testImplementation(libs.org.json)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
}
