package dev.sqlvisual.engine;

import dev.sqlvisual.csv.ColumnType;
import dev.sqlvisual.csv.CsvColumn;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class CatalogAndImportTest {

    @TempDir
    Path tmp;

    private JdbcEngine engine;

    @AfterEach
    void tearDown() {
        engine.disconnect();
    }

    private static final List<CsvColumn> COLUMNS = List.of(
            new CsvColumn("id", "ID", ColumnType.INTEGER, 1, 0),
            new CsvColumn("이름", "이름", ColumnType.TEXT, 3, 0),
            new CsvColumn("price", "PRICE", ColumnType.DECIMAL, 6, 2),
            new CsvColumn("day", "DAY_", ColumnType.DATE, 10, 0),
            new CsvColumn("at", "AT_", ColumnType.TIMESTAMP, 19, 0));

    private static List<List<String>> rows() {
        return List.of(
                Arrays.asList("1", "김하늘", "1,200.50", "2026-11-01", "2026-11-01 09:30:00"),
                Arrays.asList("2", null, null, null, null));
    }

    private void imports() {
        long n = engine.importRows("PEOPLE", COLUMNS, rows().iterator());
        assertThat(n).isEqualTo(2);
        QueryResult r = engine.execute("SELECT ID, 이름, PRICE, DAY_, AT_ FROM PEOPLE ORDER BY ID", 10);
        assertThat(r.rows().get(0).get(0)).isEqualTo(1L);
        assertThat(r.rows().get(0).get(1)).isEqualTo("김하늘");
        assertThat(r.rows().get(0).get(2)).isEqualTo("1200.5");
        assertThat(String.valueOf(r.rows().get(0).get(3))).startsWith("2026-11-01");
        assertThat(r.rows().get(0).get(4)).isEqualTo("2026-11-01T09:30:00");
        assertThat(r.rows().get(1).subList(1, 5)).containsOnlyNulls();

        engine.rollback();
        assertThat(engine.execute("SELECT COUNT(*) FROM PEOPLE", 10).rows().get(0).get(0)).isEqualTo(2L);

        List<TableInfo> tables = engine.listTables();
        TableInfo people = tables.stream().filter(t -> t.name().equalsIgnoreCase("PEOPLE")).findFirst().orElseThrow();
        assertThat(people.columns().stream().map(c -> c.name().toUpperCase())).containsExactly("ID", "이름", "PRICE", "DAY_", "AT_");
    }

    @Test
    void h2ImportsAndLists() {
        engine = new H2Engine(tmp);
        engine.connect(null);
        imports();
    }

    @Test
    void duckDbImportsAndLists() {
        engine = new DuckDbEngine(tmp.resolve("x.duckdb"));
        engine.connect(null);
        imports();
    }

    @Test
    void listingTablesKeepsUncommittedChangesRollbackable() {
        engine = new H2Engine(tmp);
        engine.connect(null);
        engine.execute("CREATE TABLE PENDING(a NUMBER)", 10);
        engine.commit();
        engine.execute("INSERT INTO PENDING VALUES (1)", 10);
        engine.listTables();
        engine.rollback();
        assertThat(engine.execute("SELECT COUNT(*) FROM PENDING", 10).rows().get(0).get(0)).isEqualTo(0L);
    }

    @Test
    void listIsSortedByName() {
        engine = new H2Engine(tmp);
        engine.connect(null);
        engine.execute("CREATE TABLE ZETA(a NUMBER)", 10);
        engine.execute("CREATE TABLE ALPHA(a NUMBER)", 10);
        assertThat(engine.listTables().stream().map(TableInfo::name)).containsExactly("ALPHA", "ZETA");
    }

    @Test
    void badValueRollsBackAndDropsTable() {
        engine = new H2Engine(tmp);
        engine.connect(null);
        List<CsvColumn> cols = List.of(new CsvColumn("n", "N", ColumnType.INTEGER, 3, 0));
        assertThatThrownBy(() -> engine.importRows("BAD", cols,
                List.of(List.of("1"), List.of("x2")).iterator()))
                .isInstanceOf(SqlEngineException.class)
                .hasMessage("2행 N 열의 값 'x2'를 정수로 바꿀 수 없습니다");
        assertThat(engine.listTables()).noneMatch(t -> t.name().equals("BAD"));
    }

    @Test
    void existingTableKeepsDatabaseMessage() {
        engine = new H2Engine(tmp);
        engine.connect(null);
        engine.execute("CREATE TABLE DUP(a NUMBER)", 10);
        List<CsvColumn> cols = List.of(new CsvColumn("a", "A", ColumnType.INTEGER, 1, 0));
        assertThatThrownBy(() -> engine.importRows("DUP", cols, List.<List<String>>of(List.of("1")).iterator()))
                .isInstanceOf(SqlEngineException.class)
                .hasMessageContaining("DUP");
        assertThat(engine.listTables()).anyMatch(t -> t.name().equals("DUP"));
    }

    @Test
    void sqlTypesPerEngine() {
        assertThat(new H2Engine(tmp).sqlType(ColumnType.TEXT, 37, 0)).isEqualTo("VARCHAR2(40)");
        assertThat(new H2Engine(tmp).sqlType(ColumnType.TEXT, 5000, 0)).isEqualTo("CLOB");
        assertThat(new OracleEngine().sqlType(ColumnType.TEXT, 3, 0)).isEqualTo("VARCHAR2(10 CHAR)");
        assertThat(new OracleEngine().sqlType(ColumnType.INTEGER, 5, 0)).isEqualTo("NUMBER(19)");
        assertThat(new DuckDbEngine(tmp.resolve("y.duckdb")).sqlType(ColumnType.DECIMAL, 8, 2)).isEqualTo("DECIMAL(38,2)");
        assertThat(new DuckDbEngine(tmp.resolve("y.duckdb")).sqlType(ColumnType.TEXT, 8, 0)).isEqualTo("VARCHAR");
        engine = new H2Engine(tmp);
    }
}
