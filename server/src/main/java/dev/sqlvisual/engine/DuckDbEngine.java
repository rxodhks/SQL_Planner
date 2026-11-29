package dev.sqlvisual.engine;

import dev.sqlvisual.csv.ColumnType;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;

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

    /** DuckDB의 UNIQUE·기본 키 묶음(드라이버의 색인 정보 대신 duckdb_constraints()) */
    @Override
    protected java.util.List<java.util.List<String>> uniqueKeys(Connection c, java.sql.DatabaseMetaData md, String catalog, String schema,
                                                             String table) {
        java.util.List<java.util.List<String>> out = new java.util.ArrayList<>();
        String sql = "SELECT constraint_column_names FROM duckdb_constraints() "
                + "WHERE table_name = ? AND constraint_type IN ('PRIMARY KEY', 'UNIQUE')";
        try (java.sql.PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setString(1, table);
            try (java.sql.ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Object v = rs.getObject(1);
                    java.util.List<String> cols = new java.util.ArrayList<>();
                    if (v instanceof java.sql.Array a) {
                        for (Object o : (Object[]) a.getArray()) {
                            cols.add(String.valueOf(o));
                        }
                    } else if (v != null) {
                        for (String part : v.toString().replaceAll("[\\[\\]]", "").split(",")) {
                            if (!part.isBlank()) {
                                cols.add(part.trim());
                            }
                        }
                    }
                    if (!cols.isEmpty()) {
                        out.add(cols);
                    }
                }
            }
        } catch (SQLException ignored) {
            // 알 수 없으면 확인하지 않는다
        }
        return out;
    }

    /**
     * DuckDB의 EXPLAIN (ANALYZE, FORMAT json)은 문장을 실제로 실행하고, 실행한 연산자 나무를 실제 행 수·시간과 함께 돌려준다.
     * DuckDB에는 되돌리기 지점(SAVEPOINT)이 없다. 그래서 데이터를 바꾸는 문장은 커밋하지 않은 변경이 없을 때만 실행하고,
     * 실행한 뒤 트랜잭션째 되돌린다. 조회는 실행 버튼과 같은 연결·같은 방식으로 실행한다.
     */
    @Override
    public synchronized Plan explain(String sql, boolean changesData) {
        String explain = PlanParsers.DUCK_SOURCE + " " + sql;
        if (!changesData) {
            return PlanParsers.duckDbAnalyze(String.valueOf(execute(explain, 1).rows().get(0).get(1)));
        }
        if (hasUncommitted()) {
            throw new SqlEngineException("DuckDB는 되돌리기 지점(SAVEPOINT)이 없어, 커밋하지 않은 변경이 있는 동안에는 "
                    + "INSERT·UPDATE·DELETE·MERGE의 실제 실행 계획을 볼 수 없습니다. 커밋하거나 롤백한 뒤 다시 보세요");
        }
        Connection c = requireConnection();
        try {
            try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery(explain)) {
                rs.next();
                Plan p = PlanParsers.duckDbAnalyze(rs.getString(2));
                return new Plan(p.source(), p.columns(), p.nodes(), p.text(), true, p.notes());
            } finally {
                c.rollback();
            }
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }
}
