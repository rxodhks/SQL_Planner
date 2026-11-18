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
}
