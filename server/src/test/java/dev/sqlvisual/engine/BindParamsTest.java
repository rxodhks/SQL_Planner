package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** 바인드 값: 글에 붙이지 않고 ?자리에 넘긴다. 페이지·전체 행 수도 같은 값으로 */
class BindParamsTest {

    @TempDir
    Path dir;

    private H2Engine h2;

    @BeforeEach
    void setUp() {
        h2 = new H2Engine(dir);
        h2.connect(null);
        h2.execute("CREATE TABLE b(id NUMBER, name VARCHAR2(10))", 10);
        h2.execute("INSERT INTO b SELECT X, 'n' || X FROM SYSTEM_RANGE(1, 2500)", 10);
        h2.execute("INSERT INTO b VALUES (9999, NULL)", 10);
        h2.commit();
    }

    @AfterEach
    void tearDown() {
        h2.disconnect();
    }

    private static BindParam in(String type, Object value) {
        return new BindParam(type, value, false);
    }

    @Test
    void valuesGoToTheQuestionMarksInOrder() {
        QueryResult r = h2.execute("SELECT id FROM b WHERE id = ? AND name = ?", 100, List.of(in("NUMBER", "2"), in("VARCHAR2", "n2")));
        assertThat(r.rows()).hasSize(1);
        assertThat(r.rows().get(0).get(0)).isEqualTo(2L);
    }

    @Test
    void aValueIsNeverPartOfTheSqlText() {
        // 글에 붙였다면 OR가 조건이 되어 모든 행이 나온다
        QueryResult r = h2.execute("SELECT COUNT(*) FROM b WHERE name = ?", 1, List.of(in("VARCHAR2", "x' OR '1'='1")));
        assertThat(r.rows().get(0).get(0)).isEqualTo(0L);
    }

    @Test
    void nullAndWrongNumbers() {
        QueryResult r = h2.execute("SELECT COUNT(*) FROM b WHERE name IS NULL AND ? IS NULL", 1, List.of(in("VARCHAR2", null)));
        assertThat(r.rows().get(0).get(0)).isEqualTo(1L);
        assertThatThrownBy(() -> h2.execute("SELECT 1 FROM b WHERE id = ?", 1, List.of(in("NUMBER", "abc"))))
                .hasMessageContaining("바인드 변수 값이 숫자가 아닙니다: abc");
    }

    @Test
    void pagesAndTotalUseTheSameValuesAndNewValuesDoNotReuseOldPages() {
        String sql = "SELECT id FROM b WHERE id > ? ORDER BY id";
        PageRead p1 = h2.readPage(sql, 1, 1000, List.of(in("NUMBER", "100")));
        assertThat(p1.rows().get(0).get(0)).isEqualTo(1101L);
        PageRead other = h2.readPage(sql, 1, 1000, List.of(in("NUMBER", "500")));
        assertThat(other.rows().get(0).get(0)).isEqualTo(1501L);
        QueryResult total = h2.executeOwn("SELECT COUNT(*) FROM (\n" + sql + "\n) \"SQLP_COUNT\"", 1, 30, List.of(in("NUMBER", "100")));
        assertThat(total.rows().get(0).get(0)).isEqualTo(2401L);
    }

    @Test
    void withoutBindsNothingChanges() {
        assertThat(h2.execute("SELECT COUNT(*) FROM b", 1, List.of()).rows().get(0).get(0)).isEqualTo(2501L);
    }
}
