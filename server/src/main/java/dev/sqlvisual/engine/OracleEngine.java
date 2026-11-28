package dev.sqlvisual.engine;

import java.sql.CallableStatement;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import java.sql.Savepoint;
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
     * 오라클의 실제 실행 계획: 이 세션에서 실행 통계를 모으게 한 뒤(STATISTICS_LEVEL=ALL) 문장을 실제로 실행하고,
     * 그 실행이 쓴 커서의 계획을 DBMS_XPLAN.DISPLAY_CURSOR(ALLSTATS LAST)와 V$SQL_PLAN_STATISTICS_ALL에서 읽는다.
     * 커서를 찾으려 문장 앞에 이번 실행만의 주석을 붙인다(주석은 계획을 바꾸지 않는다).
     * 조회는 결과를 끝까지 가져온다(그래야 실제 행 수가 끝까지 센 값이다). 데이터를 바꾸는 문장은 되돌리기 지점까지 되돌린다.
     * V$ 뷰를 읽을 권한이 없으면 어떤 권한이 필요한지 알린다.
     */
    @Override
    public synchronized Plan explain(String sql, boolean changesData) {
        String tag = "SQLP_PLAN_" + Long.toString(System.nanoTime(), 36).toUpperCase(java.util.Locale.ROOT);
        Connection c = requireConnection();
        List<String> notes = new ArrayList<>();
        try (Statement session = c.createStatement()) {
            session.execute("ALTER SESSION SET STATISTICS_LEVEL = ALL");
            try {
                Savepoint savepoint = changesData ? c.setSavepoint() : null;
                try (Statement run = c.createStatement()) {
                    run.setQueryTimeout(EXPLAIN_TIMEOUT_SECONDS);
                    String tagged = "/* " + tag + " */ " + sql;
                    if (changesData) {
                        run.executeUpdate(tagged);
                    } else {
                        run.setFetchSize(1000);
                        try (ResultSet rs = run.executeQuery(tagged)) {
                            while (rs.next()) {
                                // 끝까지 가져온다: 실제 행 수가 끝까지 센 값이 되게
                            }
                        }
                    }
                } catch (SQLTimeoutException e) {
                    notes.add(EXPLAIN_TIMEOUT_SECONDS + "초 안에 끝나지 않아 실행을 멈췄습니다. 실제 행 수·시간은 멈출 때까지의 값입니다");
                } catch (SQLException e) {
                    // 문장 자체의 오류(없는 테이블 ORA-00942 등)는 그대로 알린다
                    throw new SqlEngineException(e.getMessage(), e);
                } finally {
                    if (savepoint != null) {
                        c.rollback(savepoint);
                    }
                }
                try {
                    Plan p = cursorPlan(c, tag);
                    return new Plan(p.source(), p.columns(), p.nodes(), p.text(), changesData, p.notes()).withNotes(notes);
                } catch (SQLException e) {
                    if (e.getErrorCode() == 942 || e.getErrorCode() == 1031) {
                        throw new SqlEngineException(noViewAccess(c), e);
                    }
                    throw e;
                }
            } finally {
                session.execute("ALTER SESSION SET STATISTICS_LEVEL = TYPICAL");
            }
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    private static Plan cursorPlan(Connection c, String tag) throws SQLException {
        String sqlId;
        long child;
        try (PreparedStatement find = c.prepareStatement("SELECT SQL_ID, CHILD_NUMBER FROM V$SQL WHERE SQL_TEXT LIKE ? "
                + "ORDER BY LAST_ACTIVE_TIME DESC FETCH FIRST 1 ROWS ONLY")) {
            find.setString(1, "%" + tag + "%");
            try (ResultSet rs = find.executeQuery()) {
                if (!rs.next()) {
                    throw new SqlEngineException("방금 실행한 문장의 커서를 V$SQL에서 찾지 못했습니다");
                }
                sqlId = rs.getString(1);
                child = rs.getLong(2);
            }
        }
        List<String> xplan = new ArrayList<>();
        try (PreparedStatement display = c.prepareStatement(
                "SELECT PLAN_TABLE_OUTPUT FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(?, ?, 'ALLSTATS LAST +COST +PREDICATE'))")) {
            display.setString(1, sqlId);
            display.setLong(2, child);
            try (ResultSet rs = display.executeQuery()) {
                while (rs.next()) {
                    xplan.add(rs.getString(1));
                }
            }
        }
        List<List<Object>> rows = new ArrayList<>();
        try (PreparedStatement steps = c.prepareStatement("SELECT ID, PARENT_ID, DEPTH, OPERATION, OPTIONS, OBJECT_NAME, LAST_STARTS, "
                + "CARDINALITY, LAST_OUTPUT_ROWS, LAST_ELAPSED_TIME, COST, ACCESS_PREDICATES, FILTER_PREDICATES "
                + "FROM V$SQL_PLAN_STATISTICS_ALL WHERE SQL_ID = ? AND CHILD_NUMBER = ? ORDER BY ID")) {
            steps.setString(1, sqlId);
            steps.setLong(2, child);
            try (ResultSet rs = steps.executeQuery()) {
                while (rs.next()) {
                    List<Object> row = new ArrayList<>();
                    for (int i = 1; i <= 13; i++) {
                        row.add(rs.getObject(i));
                    }
                    rows.add(row);
                }
            }
        }
        return PlanParsers.oracleCursor(rows, xplan);
    }

    private static String noViewAccess(Connection c) {
        String user;
        try {
            user = c.getMetaData().getUserName();
        } catch (SQLException e) {
            user = "<사용자>";
        }
        return "오라클의 실제 실행 계획(DBMS_XPLAN.DISPLAY_CURSOR)을 보려면 이 계정이 V$SQL·V$SQL_PLAN·V$SQL_PLAN_STATISTICS_ALL을 "
                + "읽을 수 있어야 합니다. 관리자 계정(SYSTEM 등)으로 GRANT SELECT_CATALOG_ROLE TO " + user
                + "; 를 실행한 뒤 다시 연결하세요";
    }
}
