package dev.sqlvisual.engine;

import java.util.List;

/** 사용자에게 그대로 보여 줄 메시지를 가진 엔진 오류. output은 오류 전까지 DBMS_OUTPUT으로 출력한 줄. */
public class SqlEngineException extends RuntimeException {

    private final transient List<String> output;

    public SqlEngineException(String message) {
        this(message, null, null);
    }

    public SqlEngineException(String message, Throwable cause) {
        this(message, cause, null);
    }

    public SqlEngineException(String message, Throwable cause, List<String> output) {
        super(message, cause);
        this.output = output;
    }

    public List<String> output() {
        return output;
    }
}
