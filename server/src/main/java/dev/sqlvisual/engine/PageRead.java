package dev.sqlvisual.engine;

import java.util.List;

/** 큰 결과의 한 페이지. hasMore: 이 페이지 뒤에 행이 더 있는지. */
public record PageRead(List<String> columns, List<List<Object>> rows, boolean hasMore) {
}
