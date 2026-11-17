package dev.sqlvisual.engine;

/** 사용자에게 그대로 보여 줄 메시지를 가진 엔진 오류. */
public class SqlEngineException extends RuntimeException {

    public SqlEngineException(String message) {
        super(message);
    }

    public SqlEngineException(String message, Throwable cause) {
        super(message, cause);
    }
}
