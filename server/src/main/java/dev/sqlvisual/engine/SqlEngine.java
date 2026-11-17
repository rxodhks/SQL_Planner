package dev.sqlvisual.engine;

/** 데이터베이스 엔진 하나. 오라클 외 엔진은 이 인터페이스를 구현해 추가한다. */
public interface SqlEngine {

    EngineKind kind();

    /** 접속한다. 실패하면 SqlEngineException. */
    void connect(ConnectionInfo info);

    /** 접속을 끊는다. 접속이 없어도 예외를 던지지 않는다. */
    void disconnect();

    boolean isConnected();

    QueryResult execute(String sql, int maxRows);

    void commit();

    void rollback();
}
