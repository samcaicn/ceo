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
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("String", "API_BASE", "\"$apiBase\"")
    }

    buildTypes {
        debug {
            isMinifyEnabled = false
        }
        release {
            // 正式签名待接入密钥库（CI secret / 本地 keystore）；未配置时保持未签名，避免误发。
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
