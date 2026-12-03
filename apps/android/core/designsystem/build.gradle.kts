plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.roborazzi)
}

android {
    namespace = "com.tindivo.core.designsystem"
    // KT-1: compileSdk ≥ targetSdk. Compose 1.12, core 1.19 y lifecycle 2.11 exigen compilar contra la API 37.
    compileSdk = 37

    defaultConfig {
        minSdk = 26
    }

    // Mismo bytecode que :core:network (21), que consume la app: así todos los módulos comparten objetivo.
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    buildFeatures {
        compose = true
    }

    testOptions {
        // Robolectric necesita los recursos del módulo (la fuente Geist) para montar los componentes en la JVM.
        unitTests.isIncludeAndroidResources = true
        // Robolectric 4.17 con la API 36 crea memoria compartida con las clases internas del JDK: sin estas dos opciones de
        // la JVM de prueba (solo de prueba, no del módulo) todas las pruebas de Robolectric mueren con IllegalAccessException.
        unitTests.all {
            it.jvmArgs(
                "--add-exports=java.base/jdk.internal.access=ALL-UNNAMED",
                "--add-opens=java.base/java.io=ALL-UNNAMED",
            )
        }
    }

    lint {
        abortOnError = true
        checkDependencies = true
    }
}

dependencies {
    // El BOM fija las versiones de todas las librerías de Compose.
    api(platform(libs.androidx.compose.bom))
    api(libs.androidx.compose.material3)
    api(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    debugImplementation(libs.androidx.compose.ui.tooling)

    testImplementation(libs.junit)
    // Capturas y pruebas de comportamiento en JVM (KT-16). La versión de Compose UI test sale del mismo BOM.
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.roborazzi.junit.rule)
    // La actividad vacía que createComposeRule necesita en el manifiesto de prueba.
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
