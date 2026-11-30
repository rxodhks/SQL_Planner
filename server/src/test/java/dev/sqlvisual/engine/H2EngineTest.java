package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;

/** 실제 H2Engine(파일 DB, 오라클 모드)만의 동작 */
class H2EngineTest {

    @TempDir
    Path dir;

    private H2Engine engine;

    @BeforeEach
    void setUp() {
        engine = new H2Engine(dir);
        engine.connect(null);
        engine.execute("CREATE TABLE t(id NUMBER PRIMARY KEY)", 10);
        engine.commit();
    }

    @AfterEach
    void tearDown() {
        engine.disconnect();
    }

    private long count() {
        return ((Number) engine.execute("SELECT COUNT(*) FROM t", 1).rows().get(0).get(0)).longValue();
    }

    @Test
    void sequenceDdlCommitsLikeOracle() {
        engine.execute("INSERT INTO t VALUES (1)", 10);
        // 오라클처럼 시퀀스를 만들거나 바꾸거나 지우면 커밋된다(H2는 CREATE TABLE 등만 스스로 커밋한다)
        engine.execute("CREATE SEQUENCE s_ddl START WITH 10", 10);
        assertThat(engine.hasUncommitted()).isFalse();
        engine.rollback();
        assertThat(count()).isEqualTo(1);
        engine.execute("ALTER SEQUENCE s_ddl INCREMENT BY 2", 10);
        engine.execute("DROP SEQUENCE s_ddl", 10);
        assertThat(engine.hasUncommitted()).isFalse();
    }

    @Test
    void afterRollingBackNextvalFromANewSequenceTheFileDatabaseCanBeOpenedAgain() {
        engine.execute("CREATE SEQUENCE q START WITH 10", 10);
        engine.execute("INSERT INTO t VALUES (q.NEXTVAL)", 10);
        engine.rollback();
        engine.disconnect();
        // H2 2.3은 같은 트랜잭션에서 만든 시퀀스를 쓰고 롤백하면 닫아도 파일을 놓지 않았다
        engine = new H2Engine(dir);
        engine.connect(null);
        assertThat(count()).isEqualTo(0);
    }

    @Test
    void explainOfDmlUsingANewSequenceStillLetsTheDatabaseBeReopened() {
        engine.execute("CREATE SEQUENCE p_seq START WITH 10", 10);
        Plan p = engine.explain("INSERT INTO t VALUES (p_seq.NEXTVAL)", true);
        assertThat(p.rolledBack()).isTrue();
        assertThat(count()).isEqualTo(0);
        engine.disconnect();
        engine = new H2Engine(dir);
        engine.connect(null);
        assertThat(count()).isEqualTo(0);
    }

    @Test
    void binaryValuesAreHexAndJsonIsItsText() {
        engine.execute("CREATE TABLE b(v VARBINARY(4), r RAW(4), l BLOB, j JSON)", 10);
        engine.execute("INSERT INTO b VALUES (X'0A1B', HEXTORAW('FF00'), X'0102', JSON '{\"k\":1}')", 10);
        // 자바 객체 주소([B@…)가 아니라 오라클이 RAW를 보여 주는 것처럼 16진수로, JSON은 그 글 그대로
        assertThat(engine.execute("SELECT v, r, l, j FROM b", 1).rows().get(0)).containsExactly("0A1B", "FF00", "0102", "{\"k\":1}");
        assertThat(engine.execute("SELECT MIN(j), MAX(v) FROM b", 1).rows().get(0)).containsExactly("{\"k\":1}", "0A1B");
    }
}
