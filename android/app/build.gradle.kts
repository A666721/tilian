import java.util.Properties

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

    // 固定自用签名：签名密钥与密码不再入库（历史已清除）。
    // 本地打包：把 tilian.keystore 放到 android/ 目录（已被 .gitignore 忽略），
    //   并在 android/local.properties 里加两行：
    //     tilian.keystore.password=你的store密码
    //     tilian.key.password=你的key密码
    // GitHub Actions：由 secrets TILIAN_KEYSTORE_BASE64 / TILIAN_KEYSTORE_PASSWORD / TILIAN_KEY_PASSWORD 注入。
    val keystoreFile = rootProject.file("tilian.keystore")
    val localProps = Properties().apply {
        val f = rootProject.file("local.properties")
        if (f.exists()) f.inputStream().use { load(it) }
    }
    val tilianStorePassword = System.getenv("TILIAN_KEYSTORE_PASSWORD")
        ?: localProps.getProperty("tilian.keystore.password") ?: ""
    val tilianKeyPassword = System.getenv("TILIAN_KEY_PASSWORD")
        ?: localProps.getProperty("tilian.key.password") ?: tilianStorePassword
    val tilianSigningReady = keystoreFile.exists() && tilianStorePassword.isNotEmpty()

    signingConfigs {
        if (tilianSigningReady) {
            create("tilian") {
                storeFile = keystoreFile
                storePassword = tilianStorePassword
                keyAlias = "tilian"
                keyPassword = tilianKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            if (tilianSigningReady) signingConfig = signingConfigs.getByName("tilian")
        }
        release {
            isMinifyEnabled = false
            if (tilianSigningReady) signingConfig = signingConfigs.getByName("tilian")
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
