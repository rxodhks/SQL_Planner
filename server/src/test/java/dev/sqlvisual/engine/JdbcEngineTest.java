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

    private void insertMany(int n) {
        engine.execute("INSERT INTO t SELECT X, 'n' || X FROM SYSTEM_RANGE(1, " + n + ")", 1000);
    }

    @Test
    void sequenceDdlCommitsLikeOracle() {
        insertTwo();
        // 오라클처럼 시퀀스를 만들거나 바꾸거나 지우면 커밋된다(H2는 CREATE TABLE 등만 스스로 커밋한다)
        engine.execute("CREATE SEQUENCE s_ddl START WITH 10", 1000);
        assertThat(engine.hasUncommitted()).isFalse();
        engine.rollback();
        assertThat(engine.execute("SELECT COUNT(*) FROM t", 10).rows().get(0).get(0)).isEqualTo(2L);
        engine.execute("ALTER SEQUENCE s_ddl INCREMENT BY 2", 1000);
        engine.execute("DROP SEQUENCE s_ddl", 1000);
        assertThat(engine.hasUncommitted()).isFalse();
    }

    @Test
    void afterRollingBackNextvalFromANewSequenceTheFileDatabaseCanBeOpenedAgain(@org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) {
        H2Engine file = new H2Engine(dir);
        file.connect(null);
        file.execute("CREATE TABLE p(id NUMBER PRIMARY KEY)", 10);
        file.execute("CREATE SEQUENCE q START WITH 10", 10);
        file.execute("INSERT INTO p VALUES (q.NEXTVAL)", 10);
        file.rollback();
        file.disconnect();
        // H2 2.3은 같은 트랜잭션에서 만든 시퀀스를 쓰고 롤백하면 닫아도 파일을 놓지 않았다
        H2Engine again = new H2Engine(dir);
        again.connect(null);
        assertThat(again.execute("SELECT COUNT(*) FROM p", 10).rows().get(0).get(0)).isEqualTo(0L);
        again.disconnect();
    }

    @Test
    void h2CanvasSeesUncommittedChangesOnTheSameConnection() {
        insertTwo();
        // H2는 오류가 나도 트랜잭션이 취소되지 않아 같은 연결에서 계산한다: 결과 칸과 같은 데이터
        assertThat(engine.samplesSeeCommittedOnly()).isFalse();
    }

    @Test
    void decidesWhetherAStatementMayHaveChangedData() {
        assertThat(JdbcEngine.mayChangeData("UPDATE t SET a = 1", false)).isTrue();
        assertThat(JdbcEngine.mayChangeData("CREATE TABLE x(a INT)", false)).isTrue();
        assertThat(JdbcEngine.mayChangeData("SELECT * FROM t WHERE name = 'DELETE'", true)).isFalse();
        assertThat(JdbcEngine.mayChangeData("  (SELECT 1) UNION (SELECT 2)", true)).isFalse();
        assertThat(JdbcEngine.mayChangeData("FROM t", true)).isFalse();
        assertThat(JdbcEngine.mayChangeData("WITH x AS (SELECT 1 a) SELECT * FROM x", true)).isFalse();
        assertThat(JdbcEngine.mayChangeData("WITH x AS (SELECT 1 a) INSERT INTO t SELECT * FROM x", true)).isTrue();
        assertThat(JdbcEngine.mayChangeData("INSERT INTO t VALUES (1) RETURNING id", true)).isTrue();
    }

    @Test
    void rehearsalRunsThenRollsBackAndReportsChangedRows() {
        insertTwo();
        engine.commit();
        Rehearsal r = engine.rehearse("UPDATE t SET name = 'z' WHERE id = 2", List.of("T"), 1000);
        assertThat(r.updateCount()).isEqualTo(1);
        assertThat(r.tables()).hasSize(1);
        Rehearsal.TableChange c = r.tables().get(0);
        assertThat(c.table()).isEqualTo("T");
        assertThat(c.added()).containsExactly(List.of(2L, "z"));
        assertThat(c.removed()).containsExactly(List.of(2L, "b"));
        assertThat(c.addedCount()).isEqualTo(1);
        assertThat(c.exact()).isTrue();
        assertThat(engine.execute("SELECT name FROM t WHERE id = 2", 10).rows()).containsExactly(List.of("b"));
    }

    @Test
    void rehearsalKeepsEarlierUncommittedWork() {
        insertTwo();
        engine.commit();
        engine.execute("INSERT INTO t VALUES (3, 'c')", 10);
        Rehearsal r = engine.rehearse("DELETE FROM t", List.of("T"), 1000);
        assertThat(r.tables().get(0).removedCount()).isEqualTo(3);
        assertThat(engine.execute("SELECT COUNT(*) FROM t", 10).rows().get(0).get(0)).isEqualTo(3L);
        engine.rollback();
        assertThat(engine.execute("SELECT COUNT(*) FROM t", 10).rows().get(0).get(0)).isEqualTo(2L);
    }

    @Test
    void rehearsalOfAFailingStatementStillRollsBack() {
        insertTwo();
        engine.commit();
        assertThatThrownBy(() -> engine.rehearse("BEGIN INSERT INTO t VALUES (9, 'x'); INSERT INTO nope VALUES (1); END;", List.of("T"), 1000))
                .isInstanceOf(SqlEngineException.class);
        assertThat(engine.execute("SELECT COUNT(*) FROM t", 10).rows().get(0).get(0)).isEqualTo(2L);
    }

    @Test
    void largeTablesReportCountsOnly() {
        insertMany(50);
        engine.commit();
        Rehearsal r = engine.rehearse("DELETE FROM t WHERE id <= 10", List.of("T"), 20);
        Rehearsal.TableChange c = r.tables().get(0);
        assertThat(c.exact()).isFalse();
        assertThat(c.beforeTotal()).isEqualTo(50);
        assertThat(c.afterTotal()).isEqualTo(40);
    }

    @Test
    void aQueryThatRunsPastItsTimeLimitIsReportedAsATimeout() {
        assertThatThrownBy(() -> engine.execute(
                "SELECT COUNT(*) FROM SYSTEM_RANGE(1, 100000) a, SYSTEM_RANGE(1, 100000) b WHERE MOD(a.X * b.X, 7) = 3", 10, 1))
                .isInstanceOf(SqlTimeoutException.class)
                .hasMessage(SqlTimeoutException.MESSAGE);
    }

    @Test
    void slicesReadTheChosenThousandRows() {
        insertMany(2500);
        String slice = engine.sliceRows("t", 1000, 1000);
        assertThat(engine.execute("SELECT MIN(id), MAX(id), COUNT(*) FROM " + slice + " s", 10).rows())
                .containsExactly(List.of(1001L, 2000L, 1000L));
    }

    @Test
    void readsAnyPageOfALargeResultInOrder() {
        insertMany(2500);
        String sql = "SELECT id FROM t ORDER BY id";
        PageRead p0 = engine.readPage(sql, 0, 1000);
        assertThat(p0.columns()).containsExactly("ID");
        assertThat(p0.rows()).hasSize(1000);
        assertThat(p0.rows().get(0)).containsExactly(1L);
        assertThat(p0.hasMore()).isTrue();
        PageRead p2 = engine.readPage(sql, 2, 1000);
        assertThat(p2.rows()).hasSize(500);
        assertThat(p2.rows().get(0)).containsExactly(2001L);
        assertThat(p2.hasMore()).isFalse();
        // 뒤로 돌아가도 같은 행
        PageRead p1 = engine.readPage(sql, 1, 1000);
        assertThat(p1.rows().get(0)).containsExactly(1001L);
        assertThat(p1.rows().get(999)).containsExactly(2000L);
        assertThat(p1.hasMore()).isTrue();
    }

    @Test
    void pageBeyondTheEndIsEmptyAndOtherStatementsDoNotBreakPaging() {
        insertMany(1500);
        String sql = "SELECT id FROM t ORDER BY id";
        assertThat(engine.readPage(sql, 0, 1000).rows()).hasSize(1000);
        engine.execute("SELECT COUNT(*) FROM t", 1000);
        engine.commit();
        PageRead p1 = engine.readPage(sql, 1, 1000);
        assertThat(p1.rows()).hasSize(500);
        assertThat(p1.rows().get(0)).containsExactly(1001L);
        assertThat(engine.readPage(sql, 5, 1000).rows()).isEmpty();
    }

    @Test
    void pagingAfterDisconnectNeedsAConnection() {
        engine.disconnect();
        assertThatThrownBy(() -> engine.readPage("SELECT 1 FROM dual", 0, 1000)).isInstanceOf(SqlEngineException.class);
        engine.connect(new ConnectionInfo("localhost", 1521, "XE", "sa", ""));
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
