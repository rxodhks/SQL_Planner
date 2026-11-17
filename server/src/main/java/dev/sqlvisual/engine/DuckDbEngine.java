package dev.sqlvisual.engine;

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
}
