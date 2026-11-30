import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    namespace = "app.komori.reader"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        manifestPlaceholders["appLabel"] = "@string/app_name"
        manifestPlaceholders["activityLabel"] = "@string/main_activity_title"
        applicationId = "app.komori.reader"
        minSdk = 29
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    // The included Reader fonts are read in place from the APK, which needs them uncompressed.
    androidResources {
        noCompress += listOf("ttf", "txt")
    }
    // Release builds are signed when KOMORI_ANDROID_KEYSTORE_FILE names the release keystore
    // and KOMORI_ANDROID_KEYSTORE_PASSWORD unlocks it; without them the release APK is unsigned.
    val releaseKeystore = System.getenv("KOMORI_ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }
    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                val password = System.getenv("KOMORI_ANDROID_KEYSTORE_PASSWORD")
                    ?: throw GradleException("KOMORI_ANDROID_KEYSTORE_PASSWORD is not set")
                storeFile = file(releaseKeystore)
                storePassword = password
                keyAlias = System.getenv("KOMORI_ANDROID_KEY_ALIAS") ?: "komori"
                keyPassword = password
            }
        }
    }
    buildTypes {
        getByName("debug") {
            // KOMORI_TEST_BUILD=1 installs beside the release app, with its own data and name.
            // (`this.` keeps it from the Tauri CLI, which rewrites `applicationIdSuffix` lines
            // from `bundle.android.debugApplicationIdSuffix`.)
            if (System.getenv("KOMORI_TEST_BUILD") == "1") {
                this.applicationIdSuffix = ".test"
                manifestPlaceholders["appLabel"] = "Komori Test"
                manifestPlaceholders["activityLabel"] = "Komori Test"
            }
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (releaseKeystore != null) {
                signingConfig = signingConfigs.getByName("release")
            }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
