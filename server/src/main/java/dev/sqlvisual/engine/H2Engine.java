package dev.sqlvisual.engine;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;

/** 내장 H2. 오라클 호환 모드로 파일에 저장한다. */
public class H2Engine extends JdbcEngine {

    private final Path dir;

    public H2Engine(Path dir) {
        this.dir = dir.toAbsolutePath();
    }

    @Override
    public EngineKind kind() {
        return EngineKind.H2;
    }

    public Path dir() {
        return dir;
    }

    @Override
    protected String jdbcUrl(ConnectionInfo info) {
        return "jdbc:h2:file:" + dir.resolve("planner") + ";MODE=Oracle;DEFAULT_NULL_ORDERING=HIGH";
    }

    @Override
    protected Connection open(ConnectionInfo info) throws SQLException {
        return DriverManager.getConnection(jdbcUrl(info), "sa", "");
    }

    /** H2의 EXPLAIN은 계획을 담은 SQL 원문 한 칸을 돌려준다(실행하지 않는다). */
    @Override
    public synchronized Plan explain(String sql) {
        QueryResult r = execute("EXPLAIN " + sql, 1, EXPLAIN_TIMEOUT_SECONDS);
        return PlanParsers.h2(String.valueOf(r.rows().get(0).get(0)));
    }
}
