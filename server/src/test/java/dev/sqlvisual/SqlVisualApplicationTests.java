package dev.sqlvisual;

import dev.sqlvisual.engine.ConnectionInfo;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(properties = "sqlplanner.data-dir=${java.io.tmpdir}/sql-planner-test-${random.uuid}")
class SqlVisualApplicationTests {

    @Value("${server.address:}")
    String serverAddress;

    @Test
    void contextLoads() {
    }

    @Test
    void serverListensOnlyOnThisComputer() {
        assertThat(serverAddress).isEqualTo("127.0.0.1");
    }

    @Test
    void connectionInfoToStringHidesPassword() {
        String text = new ConnectionInfo("h", 1521, "s", "u", "secret").toString();
        assertThat(text).doesNotContain("secret");
    }
}
