package dev.sqlvisual.engine;

import java.util.List;

/**
 * SQL 실행 결과.
 * SELECT: columns와 rows를 채우고 updateCount는 null.
 * 그 외 문장: columns와 rows는 빈 리스트, updateCount는 변경된 행 수.
 */
public record QueryResult(List<String> columns, List<List<Object>> rows,
                          boolean truncated, Integer updateCount, long elapsedMs) {
}
