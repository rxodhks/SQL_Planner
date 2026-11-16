package dev.sqlvisual.engine;

import org.springframework.stereotype.Component;

/** 오라클 엔진. 씬(thin) 드라이버로 서비스 이름에 접속한다. */
@Component
public class OracleEngine extends JdbcEngine {

    @Override
    protected String jdbcUrl(ConnectionInfo info) {
        return "jdbc:oracle:thin:@//%s:%d/%s".formatted(info.host(), info.port(), info.serviceName());
    }
}
