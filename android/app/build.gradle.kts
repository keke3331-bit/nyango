plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Web版（リポジトリ直下）の画面と解析コードを、アプリ内に同梱する
val webRoot = rootProject.projectDir.parentFile
val copyWebAssets by tasks.registering(Copy::class) {
    from(webRoot) {
        include("index.html", "analysis.js", "learn.js", "manifest.json",
            "icons/**", "models/yamnet.tflite", "data/model_stats.json", "vendor/**")
    }
    into(layout.buildDirectory.dir("generated/webassets/www"))
}

android {
    namespace = "jp.nyango.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "jp.nyango.app"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "0.1." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
    }

    signingConfigs {
        create("sideload") {
            storeFile = rootProject.file("nyango-sideload.jks")
            storePassword = System.getenv("NYANGO_KS_PASS") ?: "nyango-sideload"
            keyAlias = "nyango"
            keyPassword = System.getenv("NYANGO_KS_PASS") ?: "nyango-sideload"
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("sideload")
        }
        debug {
            signingConfig = signingConfigs.getByName("sideload")
        }
    }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/webassets"))
    androidResources { noCompress += listOf("tflite", "wasm") }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

tasks.named("preBuild") { dependsOn(copyWebAssets) }

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
}
