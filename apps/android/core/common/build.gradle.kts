import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
}

// Módulo Kotlin/JVM puro (KT-2): sin Android ni Compose, se prueba con el JDK solo. Es el destino de la unificación
// (`:customer` ya lo usa para la hora de Lima) de las utilidades de dinero, celular, hora de Lima, enlaces de WhatsApp y cancelación
// que hoy se repiten en :customer.
// El JDK local puede ser más nuevo que el 21 de la CI: se compila a bytecode 21 sin exigir ese toolchain.
java {
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_21)
    }
}

sourceSets {
    test {
        // Los vectores se leen del original (`packages/contracts/fixtures/vectores/`), sin copia que pueda desviarse.
        resources.srcDir(rootProject.projectDir.resolve("../../packages/contracts/fixtures"))
    }
}

dependencies {
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.serialization.json)
    testImplementation(libs.kotlinx.coroutines.test)
}
