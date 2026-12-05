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

    /** 실행 계획 칸 위에 보이는, 계획을 얻은 방법 */
    static final String TRACE_SOURCE = "SQL 트레이스(DBMS_SESSION.SESSION_TRACE_ENABLE) → TKPROF 형식";

    /**
     * 오라클의 실제 실행 계획을 TKPROF 형식으로: 이 세션만 SQL 트레이스(10046, 기다림·실행마다 계획 통계 포함)를 켜고
     * 문장을 실제로 실행한 뒤 트레이스를 끄고, 트레이스 파일 원본을 V$DIAG_TRACE_FILE_CONTENTS로 읽어
     * TKPROF가 하는 방식 그대로 합친다(OracleTrace). 실행마다 트레이스 파일을 새로 쓰고(TRACEFILE_IDENTIFIER),
     * 문장 앞에 이번 실행만의 주석을 붙여 트레이스에서 이 문장을 찾는다(주석은 계획을 바꾸지 않는다).
     * 조회는 결과를 끝까지 가져온다. 데이터를 바꾸는 문장은 되돌리기 지점까지 되돌린다.
     * 권한(ALTER SESSION, V$ 뷰)이 없으면 어떤 권한이 필요한지 알린다.
     */
    @Override
    public synchronized Plan explain(String sql, boolean changesData) {
        String tag = "SQLP_PLAN_" + Long.toString(System.nanoTime(), 36).toUpperCase(java.util.Locale.ROOT);
        Connection c = requireConnection();
        tooOldForTrace(c);
        List<String> notes = new ArrayList<>();
        try (Statement session = c.createStatement()) {
            session.execute("ALTER SESSION SET TRACEFILE_IDENTIFIER = '" + tag + "'");
            session.execute("ALTER SESSION SET STATISTICS_LEVEL = ALL");
            try {
                try {
                    session.execute("BEGIN DBMS_SESSION.SESSION_TRACE_ENABLE(waits => TRUE, binds => FALSE, plan_stat => 'ALL_EXECUTIONS'); END;");
                } catch (SQLException e) {
                    throw privilegeOr(c, e);
                }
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
                        notes.add(EXPLAIN_TIMEOUT_SECONDS + "초 안에 끝나지 않아 실행을 멈췄습니다. 숫자는 멈출 때까지의 값입니다");
                    } catch (SQLException e) {
                        // 문장 자체의 오류(없는 테이블 ORA-00942 등)는 그대로 알린다
                        throw new SqlEngineException(e.getMessage(), e);
                    } finally {
                        if (savepoint != null) {
                            c.rollback(savepoint);
                        }
                    }
                } finally {
                    session.execute("BEGIN DBMS_SESSION.SESSION_TRACE_DISABLE; END;");
                }
            } finally {
                session.execute("ALTER SESSION SET STATISTICS_LEVEL = TYPICAL");
            }
            List<String> trace;
            try {
                trace = readTrace(c);
            } catch (SQLException e) {
                throw privilegeOr(c, e);
            }
            notes.add("cpu·elapsed·기다림 시간은 트레이스의 마이크로초 값을 TKPROF처럼 초 단위 소수 둘째 자리로 보였습니다");
            return new Plan(TRACE_SOURCE, List.of(), List.of(), OracleTrace.report(trace, tag), changesData, List.copyOf(notes));
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    /** 이 세션의 지금 트레이스 파일(이번 실행에서 새로 쓴 파일)의 줄들, 파일 안 순서대로 */
    private static List<String> readTrace(Connection c) throws SQLException {
        String path;
        try (Statement st = c.createStatement();
             ResultSet rs = st.executeQuery("SELECT VALUE FROM V$DIAG_INFO WHERE NAME = 'Default Trace File'")) {
            if (!rs.next() || rs.getString(1) == null) {
                throw new SqlEngineException("이 세션의 트레이스 파일 이름을 V$DIAG_INFO에서 찾지 못했습니다");
            }
            path = rs.getString(1);
        }
        String file = path.substring(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
        List<String> lines = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT PAYLOAD FROM (SELECT PAYLOAD, LINE_NUMBER, ROWNUM RN "
                + "FROM V$DIAG_TRACE_FILE_CONTENTS WHERE TRACE_FILENAME = ?) ORDER BY LINE_NUMBER, RN")) {
            ps.setString(1, file);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    String payload = rs.getString(1);
                    if (payload != null) {
                        // 기록 하나가 트레이스 파일 한 줄이고 끝에 줄바꿈이 붙어 온다: 그 줄바꿈은 줄의 끝일 뿐 빈 줄이 아니다
                        lines.addAll(List.of(payload.replaceFirst("\\R$", "").split("\\R", -1)));
                    }
                }
            }
        }
        return lines;
    }

    /** V$DIAG_TRACE_FILE_CONTENTS는 12.2부터 있다 */
    private static void tooOldForTrace(Connection c) {
        try {
            var md = c.getMetaData();
            int major = md.getDatabaseMajorVersion();
            int minor = md.getDatabaseMinorVersion();
            if (major < 12 || (major == 12 && minor < 2)) {
                throw new SqlEngineException("실제 실행 계획(SQL 트레이스)을 DB 안에서 읽으려면 오라클 12.2 이상이어야 합니다(지금 "
                        + major + "." + minor + "). 이 버전에서는 서버의 트레이스 파일을 TKPROF로 직접 보아야 합니다");
            }
        } catch (SQLException ignored) {
            // 버전을 모르면 그대로 해 보고, 안 되면 그 오류를 알린다
        }
    }

    /** 권한이 모자라 생긴 오류면 필요한 권한을, 아니면 오류 그대로 */
    private static SqlEngineException privilegeOr(Connection c, SQLException e) {
        if (e.getErrorCode() == 942 || e.getErrorCode() == 1031) {
            return new SqlEngineException(noTraceAccess(c), e);
        }
        return new SqlEngineException(e.getMessage(), e);
    }

    static String noTraceAccess(Connection c) {
        String user;
        try {
            user = c.getMetaData().getUserName();
        } catch (SQLException e) {
            user = "<사용자>";
        }
        return "오라클의 실제 실행 계획(SQL 트레이스, TKPROF 형식)을 보려면 이 계정이 자기 세션의 트레이스를 켜고(ALTER SESSION) "
                + "V$DIAG_INFO·V$DIAG_TRACE_FILE_CONTENTS를 읽을 수 있어야 합니다. 관리자 계정(SYSTEM 등)으로 "
                + "GRANT ALTER SESSION, SELECT_CATALOG_ROLE TO " + user + "; 를 실행한 뒤 다시 연결하세요";
    }

    // ── 되돌리며 미리보기: 부르는 프로그램의 커밋을 오라클이 막게 하고, 그 프로그램·트리거가 바꿀 수 있는 테이블도 지켜본다 ──

    @Override
    protected void guardCommits(Connection c, boolean on) throws SQLException {
        try (Statement st = c.createStatement()) {
            st.execute(on ? "ALTER SESSION DISABLE COMMIT IN PROCEDURE" : "ALTER SESSION ENABLE COMMIT IN PROCEDURE");
        }
    }

    @Override
    protected String commitBlocked(String message) {
        if (message == null || !message.contains("ORA-00034")) {
            return null;
        }
        return "미리보기를 멈췄습니다: 이 블록이 부르는 프로그램 안에서 COMMIT 또는 ROLLBACK을 하려 해서 오라클이 막았습니다(ORA-00034). "
                + "커밋되면 되돌릴 수 없기 때문이며, 바뀐 것은 모두 되돌렸습니다. 실행 버튼으로 실제로 실행하면 그 프로그램이 커밋합니다";
    }

    /** 글에서 이름처럼 보이는 낱말(문자열·따옴표 이름·주석은 빼고, 대문자로). PKG.PROC면 PKG와 PROC 둘 다 */
    static java.util.Set<String> words(String sql) {
        String code = sql.replaceAll("'(?:[^']|'')*'", " ")
                .replaceAll("\"[^\"]*\"", " ")
                .replaceAll("--[^\\n]*", " ")
                .replaceAll("/\\*[\\s\\S]*?\\*/", " ");
        java.util.Set<String> out = new java.util.LinkedHashSet<>();
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("[\\p{L}_][\\p{L}\\p{N}_$#]*").matcher(code);
        while (m.find()) {
            out.add(m.group().toUpperCase(java.util.Locale.ROOT));
        }
        return out;
    }

    @Override
    protected java.util.Set<String> watchAlso(Connection c, String sql, List<String> named) throws SQLException {
        String schema;
        try (Statement st = c.createStatement(); java.sql.ResultSet rs = st.executeQuery("SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') FROM dual")) {
            rs.next();
            schema = rs.getString(1);
        }
        // 글에 나온 이름 가운데 이 스키마의 프로그램(프로시저·함수·패키지·타입)
        java.util.Deque<String[]> todo = new java.util.ArrayDeque<>();
        java.util.Set<String> seenPrograms = new java.util.HashSet<>();
        List<String> names = new ArrayList<>(words(sql));
        for (int from = 0; from < names.size(); from += 500) {
            List<String> part = names.subList(from, Math.min(names.size(), from + 500));
            String marks = String.join(",", java.util.Collections.nCopies(part.size(), "?"));
            try (java.sql.PreparedStatement ps = c.prepareStatement("SELECT object_type, object_name FROM all_objects WHERE owner = ? "
                    + "AND object_type IN ('PROCEDURE','FUNCTION','PACKAGE','PACKAGE BODY','TYPE','TYPE BODY') AND object_name IN (" + marks + ")")) {
                ps.setString(1, schema);
                for (int i = 0; i < part.size(); i++) {
                    ps.setString(i + 2, part.get(i));
                }
                try (java.sql.ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        String[] p = {rs.getString(1), rs.getString(2)};
                        if (seenPrograms.add(p[0] + " " + p[1])) {
                            todo.add(p);
                        }
                    }
                }
            }
        }
        java.util.Set<String> tables = new java.util.LinkedHashSet<>();
        java.util.Deque<String> tableTodo = new java.util.ArrayDeque<>();
        for (String n : named) {
            tables.add(n);
            tableTodo.add(n);
        }
        // 프로그램 → 그것이 쓰는 테이블·다른 프로그램, 테이블 → 그 위의 트리거. 새로 나오는 것이 없을 때까지(많아도 500개까지)
        int budget = 500;
        while ((!todo.isEmpty() || !tableTodo.isEmpty()) && budget-- > 0) {
            if (!tableTodo.isEmpty()) {
                String table = tableTodo.poll();
                try (java.sql.PreparedStatement ps = c.prepareStatement(
                        "SELECT trigger_name FROM all_triggers WHERE table_owner = ? AND table_name = ? AND status = 'ENABLED'")) {
                    ps.setString(1, schema);
                    ps.setString(2, table);
                    try (java.sql.ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            String[] p = {"TRIGGER", rs.getString(1)};
                            if (seenPrograms.add(p[0] + " " + p[1])) {
                                todo.add(p);
                            }
                        }
                    }
                }
                continue;
            }
            String[] program = todo.poll();
            try (java.sql.PreparedStatement ps = c.prepareStatement("SELECT referenced_type, referenced_name FROM all_dependencies "
                    + "WHERE owner = ? AND type = ? AND name = ? AND referenced_owner = ?")) {
                ps.setString(1, schema);
                ps.setString(2, program[0]);
                ps.setString(3, program[1]);
                ps.setString(4, schema);
                try (java.sql.ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        String type = rs.getString(1);
                        String name = rs.getString(2);
                        if ("TABLE".equals(type)) {
                            if (tables.add(name)) {
                                tableTodo.add(name);
                            }
                        } else if (List.of("PROCEDURE", "FUNCTION", "TRIGGER", "TYPE", "TYPE BODY", "VIEW").contains(type)) {
                            if (seenPrograms.add(type + " " + name)) {
                                todo.add(new String[]{type, name});
                            }
                        } else if ("PACKAGE".equals(type)) {
                            // 패키지 명세에 기대면 몸체도 본다(실제로 일하는 곳)
                            for (String t : List.of("PACKAGE", "PACKAGE BODY")) {
                                if (seenPrograms.add(t + " " + name)) {
                                    todo.add(new String[]{t, name});
                                }
                            }
                        }
                    }
                }
            }
        }
        tables.removeAll(named);
        return tables;
    }
}
