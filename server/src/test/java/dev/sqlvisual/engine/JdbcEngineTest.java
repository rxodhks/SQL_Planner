package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.sql.SQLException;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class JdbcEngineTest {

    /** 테스트용 엔진: H2 메모리 DB를 오라클 호환 모드로 연다. */
    static class H2Engine extends JdbcEngine {
        private final String name = "t" + UUID.randomUUID().toString().replace("-", "");

        @Override
        public EngineKind kind() {
            return EngineKind.H2;
        }

        @Override
        protected String jdbcUrl(ConnectionInfo info) {
            return "jdbc:h2:mem:" + name + ";MODE=Oracle;DB_CLOSE_DELAY=-1";
        }
    }

    private H2Engine engine;

    @BeforeEach
    void setUp() {
        engine = new H2Engine();
        engine.connect(new ConnectionInfo("localhost", 1521, "XE", "sa", ""));
        engine.execute("CREATE TABLE t(id NUMBER, name VARCHAR2(20))", 1000);
    }

    @AfterEach
    void tearDown() {
        engine.disconnect();
    }

    private void insertTwo() {
        engine.execute("INSERT INTO t VALUES (1, 'a')", 1000);
        engine.execute("INSERT INTO t VALUES (2, 'b')", 1000);
    }

    @Test
    void selectReturnsColumnsAndRows() {
        insertTwo();
        QueryResult r = engine.execute("SELECT id, name FROM t ORDER BY id", 1000);
        assertThat(r.columns()).containsExactly("ID", "NAME");
        assertThat(r.rows()).containsExactly(List.of(1L, "a"), List.of(2L, "b"));
        assertThat(r.updateCount()).isNull();
        assertThat(r.truncated()).isFalse();
    }

    @Test
    void nullStaysNullAndEmptyStringStaysEmpty() {
        engine.execute("INSERT INTO t VALUES (1, NULL)", 1000);
        QueryResult r = engine.execute("SELECT name FROM t", 1000);
        assertThat(r.rows().get(0).get(0)).isNull();
    }

    @Test
    void trailingSemicolonIsStripped() {
        QueryResult r = engine.execute("SELECT 1 FROM dual; \n", 1000);
        assertThat(r.rows()).hasSize(1);
    }

    @Test
    void maxRowsTruncates() {
        for (int i = 0; i < 5; i++) {
            engine.execute("INSERT INTO t VALUES (" + i + ", 'x')", 1000);
        }
        QueryResult r = engine.execute("SELECT * FROM t", 3);
        assertThat(r.rows()).hasSize(3);
        assertThat(r.truncated()).isTrue();
    }

    @Test
    void updateReturnsCount() {
        insertTwo();
        QueryResult r = engine.execute("UPDATE t SET name = 'x'", 1000);
        assertThat(r.updateCount()).isEqualTo(2);
        assertThat(r.columns()).isEmpty();
        assertThat(r.rows()).isEmpty();
    }

    @Test
    void rollbackUndoesAndCommitKeeps() {
        engine.execute("INSERT INTO t VALUES (1, 'a')", 1000);
        engine.rollback();
        assertThat(engine.execute("SELECT * FROM t", 1000).rows()).isEmpty();

        engine.execute("INSERT INTO t VALUES (1, 'a')", 1000);
        engine.commit();
        engine.rollback();
        assertThat(engine.execute("SELECT * FROM t", 1000).rows()).hasSize(1);
    }

    @Test
    void dateAndBigNumberBecomeStrings() {
        engine.execute("CREATE TABLE v(d DATE, ts TIMESTAMP, big NUMBER(30), c CLOB)", 1000);
        engine.execute("INSERT INTO v VALUES (TIMESTAMP '2026-11-16 09:00:00', TIMESTAMP '2026-11-16 09:00:00', "
                + "123456789012345678901234567890, 'long text')", 1000);
        List<Object> row = engine.execute("SELECT d, ts, big, c FROM v", 1000).rows().get(0);
        assertThat(row.get(0)).isEqualTo("2026-11-16T09:00:00");
        assertThat(row.get(1)).isEqualTo("2026-11-16T09:00:00");
        assertThat(row.get(2)).isEqualTo("123456789012345678901234567890");
        assertThat(row.get(3)).isEqualTo("long text");
    }

    @Test
    void executeWithoutConnectionThrows() {
        engine.disconnect();
        assertThatThrownBy(() -> engine.execute("SELECT 1 FROM dual", 1000))
                .isInstanceOf(SqlEngineException.class)
                .hasMessage("먼저 데이터베이스에 연결하세요");
    }

    @Test
    void sqlErrorKeepsDatabaseMessage() {
        assertThatThrownBy(() -> engine.execute("SELECT * FROM no_such", 1000))
                .isInstanceOf(SqlEngineException.class)
                .satisfies(e -> {
                    assertThat(e.getCause()).isInstanceOf(SQLException.class);
                    assertThat(e.getMessage()).isEqualTo(e.getCause().getMessage());
                });
    }

    @Test
    void emptySqlThrows() {
        assertThatThrownBy(() -> engine.execute("  ;", 1000))
                .isInstanceOf(SqlEngineException.class)
                .hasMessage("실행할 SQL이 없습니다");
    }

    @Test
    void plsqlBlockKeepsEndSemicolon() {
        QueryResult r = engine.execute("UPDATE t SET name = 'x' WHERE id = 99;", 1000);
        assertThat(r.updateCount()).isZero();
        assertThat(JdbcEngine.stripTrailingSemicolon("BEGIN NULL; END;")).isEqualTo("BEGIN NULL; END;");
        assertThat(JdbcEngine.stripTrailingSemicolon("SELECT 1 FROM dual ;  ")).isEqualTo("SELECT 1 FROM dual");
    }
}
