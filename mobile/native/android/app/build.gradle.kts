plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val apiBase = (project.findProperty("ceobuddyApiBase") as? String)
    ?: "https://ceosaas-admin.pages.dev/mobile/api"

android {
    namespace = "com.ceobuddy.app"
    compileSdk = 35

    buildFeatures {
        buildConfig = true
        viewBinding = true
    }

    defaultConfig {
        applicationId = "com.ceobuddy.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 15
        versionName = "0.1.15"
        buildConfigField("String", "API_BASE", "\"$apiBase\"")
        // 「我的」闪退修复后的验证包：release 也抓未捕获异常堆栈（见 App.installCrashCapture），
        // 便于确认修复彻底；正式收口版本再改回 false / 移除。
        buildConfigField("boolean", "CRASH_CAPTURE", "true")
    }

    // 正式签名材料只从环境变量读（绝不入库）：SIGNING_STORE_FILE=keystore 路径，
    // SIGNING_STORE_PASSWORD / SIGNING_KEY_PASSWORD / SIGNING_KEY_ALIAS（默认 jev）。
    // CI 由 scripts/build-signed-release.sh 解码密钥并注入这组变量（KEYSTORE_BASE64/
    // KEYSTORE_PASSWORD/ANDROID_KEY_ALIAS/ANDROID_KEY_PASSWORD → SIGNING_*）。
    // 热更覆盖安装要求新包与已装包同证书，所以发布前必须显式提供这套变量；
    // 未提供时 release 保持未签名（与既有约定一致），debug 构建不受影响。
    val jevStoreFilePath = providers.environmentVariable("SIGNING_STORE_FILE").orNull
    val jevKeyPassword = providers.environmentVariable("SIGNING_KEY_PASSWORD").orNull
    val jevStorePassword = providers.environmentVariable("SIGNING_STORE_PASSWORD").orNull ?: jevKeyPassword
    val jevAlias = providers.environmentVariable("SIGNING_KEY_ALIAS").orNull ?: "jev"
    if (!jevStoreFilePath.isNullOrBlank() && !jevKeyPassword.isNullOrBlank() && !jevStorePassword.isNullOrBlank()) {
        // storeType 无法从 keystore 内容可靠识别：CI 拿到的可能是 .p12/.pfx（PKCS12）
        // 也可能是 .jks/.keystore（JKS），扩展名不一定跟真实格式一致。按扩展名推断，
        // 并允许 SIGNING_STORE_TYPE 显式覆盖，避免「能打开却签出无效包」。
        val resolvedStoreType = providers.environmentVariable("SIGNING_STORE_TYPE").orNull
            ?.takeIf { it.isNotBlank() }
            ?: if (jevStoreFilePath.endsWith(".p12", ignoreCase = true) ||
                jevStoreFilePath.endsWith(".pfx", ignoreCase = true)) "PKCS12" else "JKS"
        signingConfigs.create("jev") {
            storeFile = file(jevStoreFilePath)
            storePassword = jevStorePassword
            keyAlias = jevAlias
            keyPassword = jevKeyPassword
            storeType = resolvedStoreType
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            // 仅在提供了 SIGNING_* 环境变量时才挂正式签名，否则维持未签名。
            signingConfig = signingConfigs.findByName("jev")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.fragment:fragment-ktx:1.8.2")
    implementation("androidx.activity:activity-ktx:1.9.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.4")
    implementation("androidx.lifecycle:lifecycle-livedata-ktx:2.8.4")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.4")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.coil-kt:coil:2.6.0")
    // 热更 feed 的 Ed25519 验签（mobile/hotupdate/README.md §3）。
    // 用 BouncyCastle 而不是手写椭圆曲线算法：验签错一次就是「恶意包当官方包下」，
    // 值得为它引一个成熟库；只用 rfc8032 的静态方法，R8 会把其余部分裁掉。
    implementation("org.bouncycastle:bcprov-jdk18on:1.78.1")

    testImplementation("junit:junit:4.13.2")
    // 本机单测跑真实 org.json（android.jar 自带的是抛 Stub 的空实现）
    testImplementation("org.json:json:20240303")
    // 验签单测需要真库：android.jar 里的 BC 也是 Stub
    testImplementation("org.bouncycastle:bcprov-jdk18on:1.78.1")
}
