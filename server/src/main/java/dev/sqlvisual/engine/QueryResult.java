package dev.sqlvisual.engine;

import java.util.List;

/**
 * SQL 실행 결과.
 * SELECT: columns와 rows를 채우고 updateCount는 null.
 * 그 외 문장: columns와 rows는 빈 리스트, updateCount는 변경된 행 수.
 * output: 실행 중 DBMS_OUTPUT으로 출력한 줄(지원하지 않는 엔진은 null).
 * compileErrors: 프로시저·함수 등을 만들었을 때의 컴파일 오류(만드는 문장이 아니면 null, 오류가 없으면 빈 목록).
 * binds: out인 바인드 값을 넘긴 순서대로(바인드가 없으면 null). REFCURSOR는 {columns, rows, truncated}.
 */
public record QueryResult(List<String> columns, List<List<Object>> rows,
                          boolean truncated, Integer updateCount, long elapsedMs,
                          List<String> output, List<CompileError> compileErrors, List<Object> binds) {

    public QueryResult(List<String> columns, List<List<Object>> rows,
                       boolean truncated, Integer updateCount, long elapsedMs) {
        this(columns, rows, truncated, updateCount, elapsedMs, null, null, null);
    }

    public QueryResult(List<String> columns, List<List<Object>> rows, boolean truncated, Integer updateCount, long elapsedMs,
                       List<String> output, List<CompileError> compileErrors) {
        this(columns, rows, truncated, updateCount, elapsedMs, output, compileErrors, null);
    }

    QueryResult with(List<String> output, List<CompileError> compileErrors) {
        return new QueryResult(columns, rows, truncated, updateCount, elapsedMs, output, compileErrors, binds);
    }

    QueryResult withBinds(List<Object> outs) {
        return new QueryResult(columns, rows, truncated, updateCount, elapsedMs, output, compileErrors, outs);
    }
}
