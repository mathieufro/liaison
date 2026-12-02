// SPDX-License-Identifier: FSL-1.1-ALv2
// The Android app (Jetpack Compose + Material 3). AGP 9 compiles its Kotlin
// itself (built-in Kotlin), so no separate Kotlin Android plugin is applied.
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    // Typed Navigation Compose routes (@Serializable destinations).
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.roborazzi)
    id("liaison.native-strings")
}

/**
 * Push (T2.10): the Firebase app values come from a google-services.json kept OUT of the
 * repo, at the path in the Gradle property `liaison.googleServicesJson` or the environment
 * variable LIAISON_GOOGLE_SERVICES_JSON. They land in BuildConfig and the app initialises
 * Firebase itself (no google-services plugin). Without the file the build has push off
 * (empty values; the app logs it once), so CI and contributors build without it. A path
 * that is set but unreadable, or a file without this app's client, fails the build.
 */
val googleServicesJson: String? =
    providers.gradleProperty("liaison.googleServicesJson")
        .orElse(providers.environmentVariable("LIAISON_GOOGLE_SERVICES_JSON"))
        .orNull?.takeIf { it.isNotBlank() }

/**
 * Play Integrity (S13): the Google Cloud project number the standard requests name, from the
 * Gradle property `liaison.cloudProjectNumber` or the environment variable
 * LIAISON_CLOUD_PROJECT_NUMBER, kept out of the repo like the Firebase file. Without it the
 * build skips Play Integrity and every signup proof is the web spam check (Custom Tab).
 */
val cloudProjectNumber: Long =
    providers.gradleProperty("liaison.cloudProjectNumber")
        .orElse(providers.environmentVariable("LIAISON_CLOUD_PROJECT_NUMBER"))
        .orNull?.trim()?.takeIf { it.isNotEmpty() }
        ?.let { value -> requireNotNull(value.toLongOrNull()?.takeIf { it > 0 }) { "liaison.cloudProjectNumber / LIAISON_CLOUD_PROJECT_NUMBER must be a project number, got $value" } }
        ?: 0L

fun firebaseValues(path: String?, packageName: String): Map<String, String> {
    if (path == null) return emptyMap()
    val file = File(path)
    require(file.isFile) { "LIAISON_GOOGLE_SERVICES_JSON / liaison.googleServicesJson names $path, which is not a file" }
    val text = providers.fileContents(objects.fileProperty().fileValue(file)).asText.get()
    @Suppress("UNCHECKED_CAST")
    val root = groovy.json.JsonSlurper().parseText(text) as Map<String, Any?>
    val project = root["project_info"] as Map<String, Any?>
    @Suppress("UNCHECKED_CAST")
    val client = (root["client"] as List<Map<String, Any?>>).firstOrNull { c ->
        val info = (c["client_info"] as Map<String, Any?>)["android_client_info"] as Map<String, Any?>
        info["package_name"] == packageName
    } ?: error("$path has no Android client for $packageName")
    val clientInfo = client["client_info"] as Map<String, Any?>
    @Suppress("UNCHECKED_CAST")
    val apiKey = (client["api_key"] as List<Map<String, Any?>>).first()["current_key"] as String
    return mapOf(
        "FIREBASE_APP_ID" to clientInfo["mobilesdk_app_id"] as String,
        "FIREBASE_API_KEY" to apiKey,
        "FIREBASE_PROJECT_ID" to project["project_id"] as String,
        "FIREBASE_SENDER_ID" to project["project_number"].toString(),
    )
}

android {
    namespace = "sh.liaison.mobile"
    compileSdk = libs.versions.android.compileSdk.get().toInt()

    defaultConfig {
        applicationId = "sh.liaison.mobile"
        minSdk = libs.versions.android.minSdk.get().toInt()
        targetSdk = libs.versions.android.targetSdk.get().toInt()
        // The release train (apps/native/ci/android-train.sh) stamps the version code and the
        // server tag the build was cut from; a local build is version code 1 with no tag.
        versionCode = providers.gradleProperty("liaison.versionCode").orNull?.toInt() ?: 1
        // The same marketing version as the iOS app (MARKETING_VERSION; P2W-18).
        versionName = "2.0.0"
        // The add-on parity gate's harness (src/androidTest/.../parity, T6.4): debug test APK only.
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        val releaseTag = providers.gradleProperty("liaison.releaseTag").orNull.orEmpty()
        require(Regex("""^(nightly-\d{8}|v\d+\.\d+\.\d+)?$""").matches(releaseTag)) {
            "liaison.releaseTag must be nightly-YYYYMMDD or vX.Y.Z, got '$releaseTag'"
        }
        buildConfigField("String", "RELEASE_TAG", "\"$releaseTag\"")
        // The Cloud site host the "Create a workspace" calls go to (a walk box overrides it).
        val cloudSite = providers.gradleProperty("liaison.cloudSite").orNull?.takeIf { it.startsWith("https://") } ?: "https://liaison.sh"
        buildConfigField("String", "CLOUD_SITE", "\"${cloudSite.trimEnd('/')}\"")
        // 0: no project configured, Play Integrity off (the Custom Tab check is used).
        buildConfigField("long", "CLOUD_PROJECT_NUMBER", "${cloudProjectNumber}L")
        val firebase = firebaseValues(googleServicesJson, "sh.liaison.mobile")
        for (name in listOf("FIREBASE_APP_ID", "FIREBASE_API_KEY", "FIREBASE_PROJECT_ID", "FIREBASE_SENDER_ID")) {
            buildConfigField("String", name, "\"${firebase[name].orEmpty()}\"")
        }
    }

    // The open-source licences list both apps ship (apps/native/licences/licences.json).
    sourceSets.getByName("main").assets.directories.add("../licences")

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        // Robolectric reads the merged resources (strings, themes) of the app.
        unitTests.isIncludeAndroidResources = true
    }

    // The upload key of the release train, from the environment of the job that builds the store
    // bundle (apps/native/ci/android-train.sh). Absent everywhere else: the release build then
    // stays unsigned, as before.
    val uploadStore = providers.environmentVariable("LIAISON_ANDROID_UPLOAD_STORE_FILE").orNull
    if (uploadStore != null) {
        signingConfigs.create("upload") {
            storeFile = file(uploadStore)
            storePassword = providers.environmentVariable("LIAISON_ANDROID_UPLOAD_STORE_PASSWORD").get()
            keyAlias = providers.environmentVariable("LIAISON_ANDROID_UPLOAD_KEY_ALIAS").get()
            keyPassword = providers.environmentVariable("LIAISON_ANDROID_UPLOAD_KEY_PASSWORD").get()
        }
    }

    buildTypes {
        getByName("release") {
            signingConfigs.findByName("upload")?.let { signingConfig = it }
        }
        // The performance budget harness (S21, T2.12): a release build (no debuggable
        // overhead) signed with the debug key, profileable, whose own sources
        // (src/benchmark) start the app on a seeded stand-in server with JankStats on.
        // Never shipped: only :benchmark installs it.
        create("benchmark") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
            isDebuggable = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

kotlin {
    jvmToolchain(21)
}

/**
 * The app's strings (values/strings.xml, values-fr/strings.xml) are generated at build time from
 * apps/native/strings/keys.json and the shared locale JSON (build-logic NativeStrings), one task
 * per variant, and never committed. Tests read the debug variant's files at the path in the
 * system property `liaison.nativeStringsRes`.
 */
androidComponents {
    onVariants { variant ->
        val task = tasks.register<sh.liaison.build.GenerateNativeStrings>("generate${variant.name.replaceFirstChar { it.uppercase() }}NativeStrings") {
            keysManifest.set(rootProject.layout.projectDirectory.file("strings/keys.json"))
            localesDir.set(rootProject.layout.projectDirectory.dir("../../packages/shared/src/i18n/locales"))
        }
        variant.sources.res?.addGeneratedSourceDirectory(task, sh.liaison.build.GenerateNativeStrings::androidResDir)
    }
}

/**
 * The add-on container's web assets (assets/apphost/: app-host.html, app-host.js with the frame
 * stylesheet, app-frame.html) are built from apps/web at build time (build-logic GenerateAppHostAssets, which
 * runs `bun scripts/build-app-frame.ts --native-host`) and never committed.
 */
androidComponents {
    onVariants { variant ->
        val task = tasks.register<sh.liaison.build.GenerateAppHostAssets>("generate${variant.name.replaceFirstChar { it.uppercase() }}AppHostAssets") {
            webDir.set(rootProject.layout.projectDirectory.dir("../web"))
            frameSources.set(rootProject.layout.projectDirectory.dir("../web/src/app-frame"))
            sharedSources.set(rootProject.layout.projectDirectory.dir("../../packages/shared/src"))
            val repo = rootProject.layout.projectDirectory.dir("../..")
            styleSources.from(
                repo.dir("apps/web/src"),
                repo.file("apps/web/index.html"),
                repo.file("apps/web/public/privacy.html"),
                repo.dir("packages/app-ui/src"),
                fileTree(repo.dir("bundled-apps")) { include("*/src/**/*.ts", "*/src/**/*.tsx") },
            )
        }
        variant.sources.assets?.addGeneratedSourceDirectory(task, sh.liaison.build.GenerateAppHostAssets::outputDir)
    }
}

// Design-kit screenshot goldens live with the tests and are committed:
// recordRoborazziDebug writes them, verifyRoborazziDebug compares against them.
roborazzi {
    outputDir.set(layout.projectDirectory.dir("src/test/screenshots"))
}

dependencies {
    implementation(project(":core"))
    // The call engine (LiveKit room, Telecom, the ring, the transcript recorder).
    implementation(project(":calls"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.compose.material3.navigation.suite)
    implementation(libs.androidx.compose.material3.adaptive.layout)
    implementation(libs.androidx.compose.material3.adaptive.navigation)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.biometric)
    // Passkeys with the PRF extension: the private mailbox's passkey unlock (T4.3).
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.play.integrity)
    implementation(libs.androidx.browser)
    implementation(libs.androidx.webkit)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.core)
    debugImplementation(libs.androidx.compose.ui.tooling)
    // The benchmark build's seeded server and frame monitor (src/benchmark).
    "benchmarkImplementation"(libs.ktor.client.mock)
    "benchmarkImplementation"(libs.androidx.metrics.performance)
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.ktor.client.mock)
    testImplementation(libs.androidx.navigation.testing)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.roborazzi.junit.rule)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
    // The add-on parity gate's harness (instrumented, never in a release APK).
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.uiautomator)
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

// The modules the release APK ships, for LicencesTest (every one must be listed).
val licenceModules = tasks.register<LicenceModules>("licenceModules") {
    root.set(configurations.named("releaseRuntimeClasspath").flatMap { it.incoming.resolutionResult.rootComponent })
    output.set(layout.buildDirectory.file("licences/runtime-modules.txt"))
}
val licenceModulesPath: String = layout.buildDirectory.file("licences/runtime-modules.txt").get().asFile.absolutePath
val nativeStringsRes: String = layout.buildDirectory.dir("generated/res/generateDebugNativeStrings").get().asFile.absolutePath
tasks.withType<Test>().configureEach {
    // Every Robolectric test and screenshot golden runs in one forked JVM; Gradle's default
    // 512 MB heap ran out once the suite passed ~1300 tests (OutOfMemoryError mid-run).
    maxHeapSize = "2g"
    dependsOn(licenceModules)
    systemProperty("liaison.licenceModules", licenceModulesPath)
    dependsOn("generateDebugNativeStrings")
    systemProperty("liaison.nativeStringsRes", nativeStringsRes)
    // The generator's own tests (apps/native/build-logic), run with the app's unit tests.
    dependsOn(gradle.includedBuild("build-logic").task(":test"))
}
