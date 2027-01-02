plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.compose.compiler)
}

// The release key comes from the environment. Without it the debug key signs, so a local build still works.
val releaseSigningVars = listOf("RELEASE_STORE_FILE", "RELEASE_STORE_PASSWORD", "RELEASE_KEY_ALIAS", "RELEASE_KEY_PASSWORD")
val releaseSigningValues = releaseSigningVars.map { providers.environmentVariable(it).orNull?.takeIf(String::isNotBlank) }
val hasReleaseKey = releaseSigningValues.all { it != null }
if (!hasReleaseKey && releaseSigningValues.any { it != null }) {
  val missing = releaseSigningVars.filterIndexed { index, _ -> releaseSigningValues[index] == null }
  logger.warn("Release signing is incomplete (missing ${missing.joinToString()}), signing with the debug key")
}

android {
  namespace = "com.ghostrip.downloader"
  compileSdk = 35

  defaultConfig {
    applicationId = "com.phazmo.downloader"
    minSdk = 24
    targetSdk = 35
    versionCode = 10
    versionName = "0.8.2"
  }

  splits {
    abi {
      // Only the arm64-v8a APK is published: 55.4 MB (release with R8, v0.6.5). The universal one is 200.8 MB
      // because it also carries x86 and x86_64; it stays for x86 emulators, which the other two cannot run on.
      isEnable = true
      reset()
      include("arm64-v8a", "armeabi-v7a")
      isUniversalApk = true
    }
  }

  signingConfigs {
    if (hasReleaseKey) {
      create("release") {
        val (store, storeSecret, alias, keySecret) = releaseSigningValues.map { it!! }
        storeFile = rootProject.file(store)
        storePassword = storeSecret
        keyAlias = alias
        keyPassword = keySecret
      }
    }
  }

  buildTypes {
    release {
      // The debug key is the fallback for direct sideloading; non-debuggable so ART runs at full 60/120fps speed
      signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures {
    compose = true
    aidl = false
    buildConfig = true
    shaders = false
  }

  packaging {
    jniLibs {
      // Required by youtubedl-android so embedded Python and FFmpeg binaries are extracted on install
      useLegacyPackaging = true
    }
    resources {
      excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
  }
}

kotlin {
  jvmToolchain(17)
}

dependencies {
  val composeBom = platform(libs.androidx.compose.bom)
  implementation(composeBom)

  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.documentfile)
  implementation(libs.androidx.core.splashscreen)
  implementation(libs.androidx.lifecycle.runtime.ktx)
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.lifecycle.viewmodel.compose)

  implementation(libs.androidx.compose.ui)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.material.icons.core)

  // The QR code of Beam. Read on the phone itself: the scanner of Google Play would need the internet and Google services
  implementation(libs.androidx.camera.camera2)
  implementation(libs.androidx.camera.lifecycle)
  implementation(libs.androidx.camera.view)
  implementation(libs.zxing.core)

  implementation(libs.youtubedl.android.library)
  implementation(libs.youtubedl.android.ffmpeg)

  testImplementation(libs.junit)
  // android.jar only has empty org.json stubs in unit tests
  testImplementation(libs.json)
}
