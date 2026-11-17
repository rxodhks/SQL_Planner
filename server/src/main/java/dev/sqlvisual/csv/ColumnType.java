package dev.sqlvisual.csv;

/** CSV에서 가져올 때 고를 수 있는 컬럼 타입. */
public enum ColumnType {
    INTEGER("정수"),
    DECIMAL("소수"),
    DATE("날짜"),
    TIMESTAMP("날짜시간"),
    TEXT("문자");

    private final String label;

    ColumnType(String label) {
        this.label = label;
    }

    public String label() {
        return label;
    }
}
