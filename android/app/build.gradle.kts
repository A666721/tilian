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
        versionCode = 9
        versionName = "1.2.5"
    }

    // 固定自用签名（android/tilian.keystore 随仓库提交）：本机与 GitHub Actions 打出的包签名一致，
    // 以后任何新版本都能直接覆盖安装。仅供自用学习，不要用这套签名上架应用商店。
    signingConfigs {
        create("tilian") {
            storeFile = rootProject.file("tilian.keystore")
            storePassword = "REMOVED"
            keyAlias = "tilian"
            keyPassword = "REMOVED"
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("tilian")
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("tilian")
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
    // WebDAV 云同步需要 PROPFIND/MKCOL 等自定义 HTTP 方法，系统 HttpURLConnection 不支持
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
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
