package dev.sqlvisual.engine;

/**
 * ?자리에 넘길 바인드 값. type: NUMBER·VARCHAR2·CHAR·NCHAR·NVARCHAR2·CLOB·NCLOB·BINARY_FLOAT·BINARY_DOUBLE·REFCURSOR.
 * out이면 실행한 뒤 그 자리의 값을 돌려받는다(PL/SQL). REFCURSOR는 열린 커서의 행을 읽어 돌려준다.
 */
public record BindParam(String type, Object value, boolean out) {
}
