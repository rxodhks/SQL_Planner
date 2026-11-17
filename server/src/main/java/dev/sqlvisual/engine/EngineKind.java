package dev.sqlvisual.engine;

/** 사용할 수 있는 엔진 종류. 내장 엔진은 접속 정보 없이 바로 연결된다. */
public enum EngineKind {
    H2("내장 H2 · 오라클식", true),
    DUCKDB("내장 DuckDB · 분석용", true),
    ORACLE("오라클", false);

    private final String label;
    private final boolean builtin;

    EngineKind(String label, boolean builtin) {
        this.label = label;
        this.builtin = builtin;
    }

    public String label() {
        return label;
    }

    public boolean builtin() {
        return builtin;
    }
}
