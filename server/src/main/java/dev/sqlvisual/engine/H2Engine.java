package dev.sqlvisual.engine;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.sql.Statement;
import java.util.List;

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

    private static final java.util.regex.Pattern SEQUENCE_DDL = java.util.regex.Pattern.compile(
            "^(?:\\s|--[^\\n]*\\n|/\\*.*?\\*/)*(?:CREATE|ALTER|DROP)\\s+SEQUENCE\\b",
            java.util.regex.Pattern.CASE_INSENSITIVE | java.util.regex.Pattern.DOTALL);

    /**
     * 오라클은 시퀀스를 만들거나 바꾸거나 지우면 커밋한다. H2는 CREATE TABLE 등은 스스로 커밋하지만 시퀀스는 커밋하지 않아,
     * 같은 트랜잭션에서 만든 시퀀스를 쓰고 롤백하면 연결을 닫아도 파일을 놓지 않는다(다시 열 수 없다). 그래서 오라클처럼 커밋한다.
     */
    @Override
    protected boolean commitsImplicitly(String sql) {
        return SEQUENCE_DDL.matcher(sql).find();
    }

    /**
     * H2의 EXPLAIN ANALYZE는 문장을 실제로 실행하고, 실행한 계획을 실제로 읽은 수(scanCount)와 함께 SQL 원문으로 돌려준다.
     * 데이터를 바꾸는 문장은 되돌리기 지점을 두고 실행한 뒤 그 지점까지 되돌린다(그 전의 커밋하지 않은 변경은 남는다).
     */
    @Override
    public synchronized Plan explain(String sql, boolean changesData) {
        Connection c = requireConnection();
        try {
            Savepoint savepoint = changesData ? c.setSavepoint() : null;
            try (Statement st = c.createStatement()) {
                st.setQueryTimeout(EXPLAIN_TIMEOUT_SECONDS);
                try (ResultSet rs = st.executeQuery("EXPLAIN ANALYZE " + sql)) {
                    rs.next();
                    return new Plan("EXPLAIN ANALYZE", List.of(), List.of(), rs.getString(1), changesData, List.of());
                }
            } finally {
                if (savepoint != null) {
                    c.rollback(savepoint);
                }
            }
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }
}
