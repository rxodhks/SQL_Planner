package dev.sqlvisual.engine;

/** 정해 둔 시간 안에 끝나지 않아 DB가 멈춘 계산. 화면은 이것을 보고 데이터를 나눠 다시 계산한다. */
public class SqlTimeoutException extends SqlEngineException {

    public static final String MESSAGE = "정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다";

    public SqlTimeoutException(Throwable cause) {
        super(MESSAGE, cause);
    }

    /** 드라이버마다 다른 '시간 초과로 취소됨'을 알아본다. */
    static boolean isTimeout(java.sql.SQLException e) {
        if (e instanceof java.sql.SQLTimeoutException) {
            return true;
        }
        String state = e.getSQLState();
        String msg = e.getMessage() == null ? "" : e.getMessage().toLowerCase(java.util.Locale.ROOT);
        return "57014".equals(state) // H2 등: 문장 취소
                || e.getErrorCode() == 1013 // 오라클 ORA-01013: 사용자 요청으로 취소
                || msg.contains("ora-01013") || msg.contains("statement was canceled") || msg.contains("interrupted");
    }
}
