package dev.sqlvisual.engine;

/** 데이터베이스 접속 정보. 비밀번호는 메모리에만 있고 toString()에서 가려진다. */
public record ConnectionInfo(String host, int port, String serviceName, String username, String password) {

    @Override
    public String toString() {
        return "ConnectionInfo[host=%s, port=%d, serviceName=%s, username=%s, password=***]"
                .formatted(host, port, serviceName, username);
    }
}
