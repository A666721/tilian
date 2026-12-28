plugins {
    id("com.android.application")
}

android {
    namespace = "com.tilian.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.tilian.app"
        minSdk = 26          // Android 8.0 及以上
        targetSdk = 34
        versionCode = 3
        versionName = "1.2.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // WebViewAssetLoader：用 https 虚拟域名提供本地 assets，IndexedDB 才能正常工作
    implementation("androidx.webkit:webkit:1.12.1")
}

// 把仓库根目录的 Web 资源（index.html / assets / sample 等）同步进 APK 的 assets/www
val repoRoot = rootProject.projectDir.parentFile
val syncWebAssets by tasks.registering(Copy::class) {
    from(repoRoot) {
        include("index.html", "manifest.webmanifest", "sw.js")
        include("assets/**")
        include("sample/**")
        into("www")
    }
    into(layout.projectDirectory.dir("src/main/assets"))
}
tasks.named("preBuild") { dependsOn(syncWebAssets) }
