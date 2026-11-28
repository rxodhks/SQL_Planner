package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class DuckDbEngineTest {

    @TempDir
    Path tmp;

    private DuckDbEngine engine;

    @BeforeEach
    void setUp() {
        engine = new DuckDbEngine(tmp.resolve("planner.duckdb"));
        engine.connect(null);
        engine.execute("CREATE TABLE t(id INTEGER, name VARCHAR, price DECIMAL(10,2), d DATE)", 10);
    }

    @AfterEach
    void tearDown() {
        engine.disconnect();
    }

    @Test
    void explainRunsTheStatementAndShowsTheOperatorsWithActualRows() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL), (2, 'b', 2, NULL)", 10);
        engine.commit();
        Plan select = engine.explain("SELECT * FROM t WHERE id = 1", false);
        assertThat(select.nodes()).anySatisfy(n -> {
            assertThat(n.object()).isEqualTo("t");
            assertThat(n.values().get("operator_cardinality")).isEqualTo(1L);
        });
        assertThat(select.rolledBack()).isFalse();
        // DML은 실행한 뒤 되돌린다: 행 수 그대로, 커밋하지 않은 변경도 남지 않는다
        Plan delete = engine.explain("DELETE FROM t WHERE id = 1", true);
        assertThat(delete.rolledBack()).isTrue();
        assertThat(delete.nodes()).extracting(PlanNode::operation).contains("DELETE");
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(2L));
        assertThat(engine.samplesSeeCommittedOnly()).isFalse();
    }

    @Test
    void withUncommittedChangesDmlCannotBeExplainedBecauseDuckDbHasNoSavepoints() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        assertThatThrownBy(() -> engine.explain("DELETE FROM t", true))
                .hasMessage("DuckDB는 되돌리기 지점(SAVEPOINT)이 없어, 커밋하지 않은 변경이 있는 동안에는 INSERT·UPDATE·DELETE·MERGE의 실제 실행 계획을 볼 수 없습니다. 커밋하거나 롤백한 뒤 다시 보세요");
        // 커밋하지 않은 변경은 그대로
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(1L));
        // 조회는 볼 수 있다
        assertThat(engine.explain("SELECT * FROM t", false).nodes()).isNotEmpty();
    }

    @Test
    void whileChangesAreUncommittedTheCanvasSeesOnlyCommittedData() {
        engine.commit();
        assertThat(engine.samplesSeeCommittedOnly()).isFalse();
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        // 화면이 스스로 하는 계산은 따로 연 연결(커밋된 데이터)에서 한다: 변화 칸에 그렇게 알린다
        assertThat(engine.samplesSeeCommittedOnly()).isTrue();
        engine.commit();
        assertThat(engine.samplesSeeCommittedOnly()).isFalse();
        engine.execute("DELETE FROM t", 10);
        assertThat(engine.samplesSeeCommittedOnly()).isTrue();
        engine.rollback();
        assertThat(engine.samplesSeeCommittedOnly()).isFalse();
        // 조회만 해서는 바뀌지 않는다
        engine.execute("SELECT * FROM t", 10);
        assertThat(engine.samplesSeeCommittedOnly()).isFalse();
    }

    @Test
    void selectInsertUpdateCounts() {
        QueryResult ins = engine.execute("INSERT INTO t VALUES (1, '가', 10.50, DATE '2026-11-01'), (2, NULL, 3, NULL)", 10);
        assertThat(ins.updateCount()).isEqualTo(2);
        QueryResult sel = engine.execute("SELECT id, name, price, d FROM t ORDER BY id", 10);
        assertThat(sel.columns()).containsExactly("id", "name", "price", "d");
        assertThat(sel.rows().get(0)).containsExactly(1, "가", "10.5", "2026-11-01");
        assertThat(sel.rows().get(1)).containsExactly(2, null, 3L, null);
        QueryResult upd = engine.execute("UPDATE t SET name = 'x'", 10);
        assertThat(upd.updateCount()).isEqualTo(2);
    }

    @Test
    void hugeIntSumsAreNumbersLikeOtherIntegers() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL), (2, 'b', 2, NULL)", 10);
        // DuckDB의 SUM(정수)은 HUGEINT: 다른 정수처럼 숫자로, 15자리를 넘으면 글자로 그대로
        QueryResult r = engine.execute("SELECT SUM(1), SUM(id), CAST('123456789012345678901' AS HUGEINT) FROM t", 10);
        assertThat(r.rows()).containsExactly(List.of(2L, 3L, "123456789012345678901"));
    }

    @Test
    void maxRowsTruncatesEvenWithoutSetMaxRows() {
        QueryResult r = engine.execute("SELECT * FROM range(1500)", 1000);
        assertThat(r.rows()).hasSize(1000);
        assertThat(r.truncated()).isTrue();
    }

    @Test
    void commitAndRollback() {
        engine.commit();
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        engine.rollback();
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(0L));
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        engine.commit();
        engine.rollback();
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(1L));
    }

    @Test
    void firstRowsSubqueryWorksInDuckDb() {
        engine.execute("INSERT INTO t SELECT i, 'n', 1, NULL FROM range(50) r(i)", 10);
        QueryResult r = engine.execute("SELECT count(*) FROM " + engine.firstRows("t", 7) + " x", 10);
        assertThat(r.rows()).containsExactly(List.of(7L));
    }

    @Test
    void kindIsDuckDb() {
        assertThat(engine.kind()).isEqualTo(EngineKind.DUCKDB);
    }

    @Test
    void rehearsalWithoutSavepointsRollsBackTheWholeTransactionWhenNothingIsPending() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL), (2, 'b', 2, NULL)", 10);
        engine.commit();
        Rehearsal r = engine.rehearse("DELETE FROM t WHERE id = 2", List.of("T"), 1000);
        assertThat(r.updateCount()).isEqualTo(1);
        assertThat(r.tables().get(0).removedCount()).isEqualTo(1);
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(2L));
        // 되돌린 뒤에도 커밋하지 않은 변경이 없는 상태로 남는다
        assertThat(engine.rehearse("DELETE FROM t", List.of("T"), 1000).tables().get(0).removedCount()).isEqualTo(2);
    }

    @Test
    void rehearsalRefusesWhileThereAreUncommittedChangesAndKeepsThem() {
        engine.commit();
        engine.execute("INSERT INTO t VALUES (9, 'z', 1, NULL)", 10);
        assertThatThrownBy(() -> engine.rehearse("DELETE FROM t", List.of("T"), 1000))
                .isInstanceOf(SqlEngineException.class)
                .hasMessageStartingWith("커밋하지 않은 변경이 있어 되돌리며 미리보기를 할 수 없습니다");
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(1L));
        engine.commit();
        assertThat(engine.rehearse("DELETE FROM t", List.of("T"), 1000).tables().get(0).removedCount()).isEqualTo(1);
        engine.execute("INSERT INTO t VALUES (10, 'y', 1, NULL)", 10);
        engine.rollback();
        assertThat(engine.rehearse("DELETE FROM t", List.of("T"), 1000).updateCount()).isEqualTo(1);
    }

    @Test
    @Timeout(60)
    void aLongQueryStopsAtItsTimeLimitAndTheConnectionStaysUsable() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        engine.commit();
        long started = System.nanoTime();
        assertThatThrownBy(() -> engine.execute(
                "SELECT count(*) FROM range(1000000000) a, range(100000) b WHERE (a.range * b.range) % 7 = 3", 10, 1))
                .isInstanceOf(SqlTimeoutException.class)
                .hasMessage(SqlTimeoutException.MESSAGE);
        assertThat((System.nanoTime() - started) / 1_000_000_000.0).isLessThan(15);
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(1L));
        engine.execute("INSERT INTO t VALUES (2, 'b', 1, NULL)", 10);
        engine.commit();
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(2L));
    }

    private static final String SLOW = "SELECT count(*) FROM range(1000000000) a, range(100000) b WHERE (a.range * b.range) % 7 = 3";

    @Test
    @Timeout(60)
    void aStoppedAutomaticQueryLeavesUncommittedChangesAlone() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        engine.commit();
        engine.execute("INSERT INTO t VALUES (2, 'b', 1, NULL)", 10);
        assertThatThrownBy(() -> engine.execute(SLOW, 10, 1)).isInstanceOf(SqlTimeoutException.class);
        // 자동 계산의 실행 중 오류도 사용자의 트랜잭션을 건드리지 않는다
        assertThatThrownBy(() -> engine.execute("SELECT CAST('x' AS INTEGER)", 10, 3)).isInstanceOf(SqlEngineException.class);
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(2L));
        engine.commit();
        engine.rollback();
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(2L));
    }

    @Test
    void aRuntimeErrorWithNothingPendingKeepsTheConnectionUsable() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        engine.commit();
        assertThatThrownBy(() -> engine.execute("SELECT CAST('x' AS INTEGER)", 10))
                .isInstanceOf(SqlEngineException.class)
                .hasMessageNotContaining("커밋하지 않은 변경");
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(1L));
    }

    @Test
    void aRuntimeErrorInTheUsersOwnStatementSaysTheUncommittedChangesWereCancelled() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        engine.commit();
        engine.execute("INSERT INTO t VALUES (2, 'b', 1, NULL)", 10);
        assertThatThrownBy(() -> engine.execute("SELECT CAST('x' AS INTEGER)", 10))
                .isInstanceOf(SqlEngineException.class)
                .hasMessageContaining(JdbcEngine.CANCELLED_BY_ERROR);
        // 연결은 다시 쓸 수 있고, 커밋한 데이터만 남는다
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(1L));
        // 문법 오류는 트랜잭션을 취소하지 않는다
        engine.execute("INSERT INTO t VALUES (3, 'c', 1, NULL)", 10);
        assertThatThrownBy(() -> engine.execute("SELEC 1", 10)).hasMessageNotContaining(JdbcEngine.CANCELLED_BY_ERROR);
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(2L));
    }

    @Test
    void automaticQueriesUseCommittedDataButStillSeeTablesNotCommittedYet() {
        engine.execute("INSERT INTO t VALUES (1, 'a', 1, NULL)", 10);
        engine.commit();
        engine.execute("INSERT INTO t VALUES (2, 'b', 1, NULL)", 10);
        // 자동 계산은 커밋한 데이터로, 사용자 조회에 딸린 계산은 사용자와 같은 트랜잭션으로
        assertThat(engine.execute("SELECT count(*) FROM t", 10, 3).rows()).containsExactly(List.of(1L));
        assertThat(engine.executeOwn("SELECT count(*) FROM t", 10, 60).rows()).containsExactly(List.of(2L));
        // 아직 커밋하지 않은 테이블은 사용자의 연결에서 다시 계산한다
        engine.execute("CREATE TABLE fresh AS SELECT 7 AS v", 10);
        assertThat(engine.execute("SELECT v FROM fresh", 10, 3).rows()).containsExactly(List.of(7));
        assertThat(engine.execute("SELECT count(*) FROM t", 10).rows()).containsExactly(List.of(2L));
    }
}
