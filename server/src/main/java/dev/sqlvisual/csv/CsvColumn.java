package dev.sqlvisual.csv;

/**
 * CSV 컬럼 하나.
 *
 * @param sourceName CSV 머리글 그대로
 * @param name       테이블에 쓸 이름
 * @param maxLength  가장 긴 값의 글자 수
 * @param scale      소수점 아래 최대 자릿수(소수일 때)
 */
public record CsvColumn(String sourceName, String name, ColumnType type, int maxLength, int scale) {
}
