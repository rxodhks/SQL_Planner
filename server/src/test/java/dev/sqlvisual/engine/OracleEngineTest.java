package dev.sqlvisual.engine;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class OracleEngineTest {

    @Test
    void buildsThinUrl() {
        String url = new OracleEngine().jdbcUrl(new ConnectionInfo("localhost", 1521, "XE", "u", "p"));
        assertThat(url).isEqualTo("jdbc:oracle:thin:@//localhost:1521/XE");
    }
}
