package dev.sqlvisual.engine;

import dev.sqlvisual.csv.ColumnType;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;

/** 내장 DuckDB. 분석용, 파일 하나에 저장한다. */
public class DuckDbEngine extends JdbcEngine {

    private final Path file;

    public DuckDbEngine(Path file) {
        this.file = file.toAbsolutePath();
    }

    @Override
    public EngineKind kind() {
        return EngineKind.DUCKDB;
    }

    public Path file() {
        return file;
    }

    @Override
    protected String jdbcUrl(ConnectionInfo info) {
        return "jdbc:duckdb:" + file;
    }

    @Override
    protected Connection open(ConnectionInfo info) throws SQLException {
        return DriverManager.getConnection(jdbcUrl(info));
    }

    @Override
    public String sqlType(ColumnType type, int maxLength, int scale) {
        return switch (type) {
            case INTEGER -> "BIGINT";
            case DECIMAL -> "DECIMAL(38," + Math.min(scale, 37) + ")";
            case DATE -> "DATE";
            case TIMESTAMP -> "TIMESTAMP";
            case TEXT -> "VARCHAR";
        };
    }

    /** DuckDB 드라이버는 setQueryTimeout을 받아도 지키지 않으므로, 시간이 되면 문장을 취소한다. */
    @Override
    protected boolean honorsQueryTimeout() {
        return false;
    }

    /** DuckDB는 실행 중 오류(멈춘 것 포함)가 나면 트랜잭션 전체를 취소한다. */
    @Override
    protected boolean abortsTransactionOnError() {
        return true;
    }

    /** 같은 DB를 보는 두 번째 연결: DuckDBConnection.duplicate(). 드라이버는 실행할 때만 있으므로 이름으로 부른다. */
    @Override
    protected Connection openReader(Connection main) throws SQLException {
        try {
            Object duck = main.unwrap(Class.forName("org.duckdb.DuckDBConnection"));
            return (Connection) duck.getClass().getMethod("duplicate").invoke(duck);
        } catch (ReflectiveOperationException e) {
            throw new SQLException("DuckDB 읽기 연결을 열지 못했습니다: " + e.getMessage(), e);
        }
    }

    @Override
    public String oneRow() {
        return "(SELECT 1 AS \"SQLP_ONE\")";
    }

    @Override
    public String firstRows(String quotedTable, int n) {
        return "(SELECT * FROM " + quotedTable + " LIMIT " + n + ")";
    }

    @Override
    public String sliceRows(String quotedTable, long offset, int n) {
        return "(SELECT * FROM " + quotedTable + " LIMIT " + n + " OFFSET " + offset + ")";
    }
}
