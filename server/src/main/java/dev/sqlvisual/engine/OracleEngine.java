package dev.sqlvisual.engine;

/** 오라클 엔진. 씬(thin) 드라이버로 서비스 이름에 접속한다. */
public class OracleEngine extends JdbcEngine {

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
}
