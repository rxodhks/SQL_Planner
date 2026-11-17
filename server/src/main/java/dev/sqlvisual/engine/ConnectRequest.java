package dev.sqlvisual.engine;

/** 연결 요청. 내장 엔진은 engine만 있으면 되고, 오라클은 나머지 필드가 필요하다. */
public record ConnectRequest(EngineKind engine, String host, Integer port, String serviceName,
                             String username, String password) {

    @Override
    public String toString() {
        return "ConnectRequest[engine=%s, host=%s, port=%s, serviceName=%s, username=%s, password=***]"
                .formatted(engine, host, port, serviceName, username);
    }
}
