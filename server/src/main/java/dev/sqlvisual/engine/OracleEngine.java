package dev.sqlvisual.engine;

import java.sql.CallableStatement;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.List;

/** 오라클 엔진. 씬(thin) 드라이버로 서비스 이름에 접속한다. */
public class OracleEngine extends JdbcEngine {

    /** 한 번 실행에서 꺼낼 출력 줄 수 상한 */
    static final int MAX_OUTPUT_LINES = 10_000;

    @Override
    public EngineKind kind() {
        return EngineKind.ORACLE;
    }

    @Override
    protected String jdbcUrl(ConnectionInfo info) {
        return "jdbc:oracle:thin:@//%s:%d/%s".formatted(info.host(), info.port(), info.serviceName());
    }

    @Override
    protected String textType(int length) {
        return "VARCHAR2(" + length + " CHAR)";
    }

    /** SET SERVEROUTPUT ON과 같다. 버퍼 크기 제한 없이 켠다. */
    @Override
    protected void prepare(Connection c) throws SQLException {
        try (Statement st = c.createStatement()) {
            st.execute("BEGIN DBMS_OUTPUT.ENABLE(NULL); END;");
        }
    }

    @Override
    protected List<String> readOutput(Connection c) throws SQLException {
        List<String> lines = new ArrayList<>();
        try (CallableStatement cs = c.prepareCall("BEGIN DBMS_OUTPUT.GET_LINE(?, ?); END;")) {
            cs.registerOutParameter(1, Types.VARCHAR);
            cs.registerOutParameter(2, Types.INTEGER);
            while (lines.size() < MAX_OUTPUT_LINES) {
                cs.execute();
                if (cs.getInt(2) != 0) {
                    break;
                }
                String line = cs.getString(1);
                lines.add(line == null ? "" : line);
            }
        }
        return lines;
    }

    @Override
    protected List<CompileError> compileErrors(Connection c, PlsqlObject object) throws SQLException {
        String sql = "SELECT line, position, text, attribute FROM all_errors"
                + " WHERE owner = NVL(?, USER) AND name = ? AND type = ? ORDER BY sequence";
        List<CompileError> errors = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setString(1, object.owner());
            ps.setString(2, object.name());
            ps.setString(3, object.type());
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    errors.add(new CompileError(rs.getInt(1), rs.getInt(2), rs.getString(3).strip(), rs.getString(4)));
                }
            }
        }
        return errors;
    }

    /**
     * 오라클의 준비(prepare)는 문장을 해석하지 않는다. DBMS_SQL.PARSE로 해석만 한다(DML은 해석만 해도 실행되지 않는다).
     */
    @Override
    public synchronized void parseOnly(String sql) {
        String block = "DECLARE c INTEGER := DBMS_SQL.OPEN_CURSOR; BEGIN "
                + "DBMS_SQL.PARSE(c, ?, DBMS_SQL.NATIVE); DBMS_SQL.CLOSE_CURSOR(c); "
                + "EXCEPTION WHEN OTHERS THEN IF DBMS_SQL.IS_OPEN(c) THEN DBMS_SQL.CLOSE_CURSOR(c); END IF; RAISE; END;";
        try (CallableStatement cs = requireConnection().prepareCall(block)) {
            cs.setString(1, sql);
            cs.execute();
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    /**
     * EXPLAIN PLAN은 계획을 PLAN_TABLE(세션마다 따로인 임시 테이블)에 적는다(실행하지 않는다).
     * 이번 계획만 고르려 이름을 붙이고, 읽은 뒤 지운다. 사용자의 커밋하지 않은 변경 표시는 건드리지 않는다.
     */
    @Override
    public synchronized Plan explain(String sql) {
        String id = "SQLP" + Long.toString(System.nanoTime(), 36).toUpperCase(java.util.Locale.ROOT);
        try (Statement st = requireConnection().createStatement()) {
            st.setQueryTimeout(EXPLAIN_TIMEOUT_SECONDS);
            st.execute("EXPLAIN PLAN SET STATEMENT_ID = '" + id + "' FOR " + sql);
            List<List<Object>> rows = new ArrayList<>();
            try (ResultSet rs = st.executeQuery("SELECT ID, PARENT_ID, DEPTH, OPERATION, OPTIONS, OBJECT_NAME, COST, CARDINALITY, "
                    + "ACCESS_PREDICATES, FILTER_PREDICATES FROM PLAN_TABLE WHERE STATEMENT_ID = '" + id + "' ORDER BY ID")) {
                while (rs.next()) {
                    List<Object> row = new ArrayList<>();
                    for (int i = 1; i <= 10; i++) {
                        row.add(rs.getObject(i));
                    }
                    rows.add(row);
                }
            }
            st.execute("DELETE FROM PLAN_TABLE WHERE STATEMENT_ID = '" + id + "'");
            return PlanParsers.oracle(rows);
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }
}
