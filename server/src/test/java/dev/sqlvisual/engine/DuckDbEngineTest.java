package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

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
}
