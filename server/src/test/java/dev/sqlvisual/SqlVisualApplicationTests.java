package dev.sqlvisual;

import dev.sqlvisual.engine.ConnectionInfo;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
class SqlVisualApplicationTests {

    @Test
    void contextLoads() {
    }

    @Test
    void connectionInfoToStringHidesPassword() {
        String text = new ConnectionInfo("h", 1521, "s", "u", "secret").toString();
        assertThat(text).doesNotContain("secret");
    }
}
