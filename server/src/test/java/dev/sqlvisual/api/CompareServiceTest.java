package dev.sqlvisual.api;

import dev.sqlvisual.engine.H2Engine;
import dev.sqlvisual.engine.SqlEngineException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** 결과 비교: 두 조회 결과를 DB가 전체 행으로, 순서와 상관없이 같은 행이 몇 번씩 있는지까지 비교한다 */
class CompareServiceTest {

    @TempDir
    Path dir;

    private H2Engine h2;
    private CompareService svc;

    @BeforeEach
    void setUp() {
        h2 = new H2Engine(dir);
        h2.connect(null);
        h2.execute("CREATE TABLE t(id NUMBER, city VARCHAR2(10))", 10);
        h2.execute("INSERT INTO t VALUES (1,'Seoul'),(2,'Busan'),(3,NULL),(4,'Seoul')", 10);
        h2.commit();
        svc = new CompareService(null);
    }

    @AfterEach
    void tearDown() {
        h2.disconnect();
    }

    private CompareService.Comparison compare(String base, String other) {
        return svc.compare(h2, new CompareService.Request(base, other));
    }

    @Test
    void sameRowsInADifferentOrderAreTheSame() {
        CompareService.Comparison c = compare("SELECT id, city FROM t ORDER BY id", "SELECT id, city FROM t ORDER BY city DESC, id");
        assertThat(c.baseRows()).isEqualTo(4L);
        assertThat(c.otherRows()).isEqualTo(4L);
        assertThat(c.same()).isEqualTo(4L);
        assertThat(c.differentGroups()).isEqualTo(0L);
        assertThat(c.rows()).isEmpty();
        assertThat(c.columns()).containsExactly("ID", "CITY");
    }

    @Test
    void duplicatesCountSoTwoOnesAndOneTwoDifferFromOneOneAndTwoTwos() {
        CompareService.Comparison c = compare("SELECT city FROM t WHERE id IN (1,2,4)", "SELECT city FROM t WHERE id IN (1,2) UNION ALL SELECT 'Busan' FROM dual");
        assertThat(c.same()).isEqualTo(2L);
        assertThat(c.differentGroups()).isEqualTo(2L);
        assertThat(c.rows()).hasSize(2);
        CompareService.Diff busan = c.rows().stream().filter(d -> "Busan".equals(d.values().get(0))).findFirst().orElseThrow();
        assertThat(busan.base()).isEqualTo(1L);
        assertThat(busan.other()).isEqualTo(2L);
        CompareService.Diff seoul = c.rows().stream().filter(d -> "Seoul".equals(d.values().get(0))).findFirst().orElseThrow();
        assertThat(seoul.base()).isEqualTo(2L);
        assertThat(seoul.other()).isEqualTo(1L);
    }

    @Test
    void nullEqualsNullForComparison() {
        CompareService.Comparison c = compare("SELECT city FROM t WHERE id = 3", "SELECT CAST(NULL AS VARCHAR2(10)) FROM dual");
        assertThat(c.same()).isEqualTo(1L);
        assertThat(c.differentGroups()).isEqualTo(0L);
    }

    @Test
    void columnsAreComparedByPositionAndDifferentNamesAreReported() {
        CompareService.Comparison c = compare("SELECT id, city FROM t", "SELECT id AS n, city AS c FROM t");
        assertThat(c.same()).isEqualTo(4L);
        assertThat(c.otherColumns()).containsExactly("N", "C");
    }

    @Test
    void duplicateColumnNamesAndWithAndFetchFirstWork() {
        CompareService.Comparison c = compare("SELECT id AS a, id AS a FROM t", "WITH x AS (SELECT id FROM t) SELECT id, id FROM x ORDER BY id FETCH FIRST 3 ROWS ONLY");
        assertThat(c.baseRows()).isEqualTo(4L);
        assertThat(c.otherRows()).isEqualTo(3L);
        assertThat(c.same()).isEqualTo(3L);
        assertThat(c.rows()).hasSize(1);
        assertThat(c.rows().get(0).values()).containsExactly(4L, 4L);
    }

    @Test
    void differentColumnCountsAreRefused() {
        assertThatThrownBy(() -> compare("SELECT id FROM t", "SELECT id, city FROM t"))
                .isInstanceOf(SqlEngineException.class)
                .hasMessageContaining("열 개수가 다릅니다(기준 1개, 비교 2개)");
    }

    @Test
    void onlyReadOnlyQueriesAreRun() {
        for (String bad : List.of("DELETE FROM t", "SELECT 1 FROM dual; DROP TABLE t", "SELECT seq.NEXTVAL FROM dual", "UPDATE t SET id = 1")) {
            assertThatThrownBy(() -> compare("SELECT id FROM t", bad)).as(bad).hasMessageContaining("비교는 조회 문장(SELECT·WITH) 하나만");
        }
        assertThat(h2.execute("SELECT COUNT(*) FROM t", 1).rows().get(0).get(0)).isEqualTo(4L);
    }

    @Test
    void diffRowsStopAtTheLimitButCountsAreExact() {
        h2.execute("CREATE TABLE big AS SELECT X AS id FROM SYSTEM_RANGE(1, " + (CompareService.ROWS + 100) + ")", 10);
        CompareService.Comparison c = compare("SELECT id FROM big", "SELECT id FROM big WHERE 1 = 0");
        assertThat(c.baseRows()).isEqualTo((long) CompareService.ROWS + 100);
        assertThat(c.otherRows()).isEqualTo(0L);
        assertThat(c.differentGroups()).isEqualTo((long) CompareService.ROWS + 100);
        assertThat(c.rows()).hasSize(CompareService.ROWS);
        assertThat(c.truncated()).isTrue();
        assertThat(Arrays.asList(c.rows().get(0).base(), c.rows().get(0).other())).containsExactly(1L, 0L);
    }
}
