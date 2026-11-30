// SPDX-License-Identifier: FSL-1.1-ALv2
plugins {
    `kotlin-dsl`
}

gradlePlugin {
    plugins {
        register("nativeStrings") {
            id = "liaison.native-strings"
            implementationClass = "sh.liaison.build.NativeStringsPlugin"
        }
    }
}

dependencies {
    testImplementation(libs.junit)
}
