package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class EngineManagerTest {

    @TempDir
    Path tmp;

    private EngineManager manager;

    @AfterEach
    void tearDown() {
        if (manager != null) {
            manager.disconnect();
        }
    }

    private static Object first(QueryResult r) {
        return r.rows().get(0).get(0);
    }

    @Test
    void startsConnectedToH2() {
        manager = new EngineManager(tmp);
        assertThat(manager.current().kind()).isEqualTo(EngineKind.H2);
        assertThat(manager.current().isConnected()).isTrue();
        assertThat(manager.label()).contains(tmp.resolve("h2").toString());
    }

    @Test
    void h2AcceptsOracleSyntax() {
        manager = new EngineManager(tmp);
        QueryResult r = manager.current().execute(
                "SELECT NVL(NULL, 'x') AS a, DECODE(1, 1, 'one', 'other') AS b, ROWNUM AS rn, SYSDATE AS d FROM dual", 10);
        assertThat(r.rows().get(0).subList(0, 3)).containsExactly("x", "one", 1L);
        assertThat(r.rows().get(0).get(3)).isInstanceOf(String.class);
    }

    @Test
    void h2TablesSurviveRestart() {
        manager = new EngineManager(tmp);
        manager.current().execute("CREATE TABLE kept(id NUMBER)", 10);
        manager.current().execute("INSERT INTO kept VALUES (7)", 10);
        manager.current().commit();
        manager.disconnect();

        manager = new EngineManager(tmp);
        assertThat(first(manager.current().execute("SELECT id FROM kept", 10))).isEqualTo(7L);
    }

    @Test
    void createsMissingDataDir() {
        Path nested = tmp.resolve("a/b/c");
        manager = new EngineManager(nested);
        assertThat(Files.isDirectory(nested.resolve("h2"))).isTrue();
        assertThat(manager.current().isConnected()).isTrue();
    }

    @Test
    void switchToDuckDbAndBack() {
        manager = new EngineManager(tmp);
        manager.connect(new ConnectRequest(EngineKind.DUCKDB, null, null, null, null, null));
        assertThat(manager.current().kind()).isEqualTo(EngineKind.DUCKDB);
        manager.current().execute("CREATE TABLE d(x INTEGER)", 10);
        manager.current().execute("INSERT INTO d VALUES (1), (2)", 10);
        assertThat(first(manager.current().execute("SELECT count(*) FROM d", 10))).isEqualTo(2L);
        assertThat(manager.label()).contains(tmp.resolve("duckdb").toString());

        manager.connect(new ConnectRequest(EngineKind.H2, null, null, null, null, null));
        assertThat(manager.current().kind()).isEqualTo(EngineKind.H2);
        assertThat(manager.current().execute("SELECT 1 FROM dual", 10).rows()).hasSize(1);
    }

    @Test
    void failedOracleConnectKeepsCurrentEngine() {
        manager = new EngineManager(tmp);
        assertThatThrownBy(() -> manager.connect(
                new ConnectRequest(EngineKind.ORACLE, "127.0.0.1", 1, "XE", "u", "p")))
                .isInstanceOf(SqlEngineException.class);
        assertThat(manager.current().kind()).isEqualTo(EngineKind.H2);
        assertThat(manager.current().isConnected()).isTrue();
    }

    @Test
    void oracleRequiresConnectionFields() {
        manager = new EngineManager(tmp);
        assertThatThrownBy(() -> manager.connect(
                new ConnectRequest(EngineKind.ORACLE, "localhost", 1521, "XE", " ", "p")))
                .isInstanceOf(SqlEngineException.class)
                .hasMessage("오라클 접속 정보(호스트, 포트, 서비스 이름, 사용자 이름)를 모두 입력하세요");
    }

    @Test
    void switchingRollsBackUncommitted() {
        manager = new EngineManager(tmp);
        manager.current().execute("CREATE TABLE s(id NUMBER)", 10);
        manager.current().commit();
        manager.current().execute("INSERT INTO s VALUES (1)", 10);
        manager.connect(new ConnectRequest(EngineKind.DUCKDB, null, null, null, null, null));
        manager.connect(new ConnectRequest(EngineKind.H2, null, null, null, null, null));
        assertThat(manager.current().execute("SELECT * FROM s", 10).rows()).isEmpty();
    }

    @Test
    void disconnectThenQueryAsksToConnect() {
        manager = new EngineManager(tmp);
        manager.disconnect();
        assertThat(manager.current().isConnected()).isFalse();
        assertThat(manager.label()).isNull();
        assertThatThrownBy(() -> manager.current().execute("SELECT 1 FROM dual", 10))
                .hasMessage("먼저 데이터베이스에 연결하세요");
    }

    @Test
    void engineLabels() {
        assertThat(List.of(EngineKind.values()).stream().map(EngineKind::label))
                .containsExactly("내장 H2 · 오라클식", "내장 DuckDB · 분석용", "오라클");
        assertThat(EngineKind.H2.builtin()).isTrue();
        assertThat(EngineKind.DUCKDB.builtin()).isTrue();
        assertThat(EngineKind.ORACLE.builtin()).isFalse();
    }
}
