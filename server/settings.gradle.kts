plugins {
    // 자바 21이 없는 PC에서는 툴체인용 JDK 21을 자동으로 내려받는다.
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}

rootProject.name = "sql-planner-server"
