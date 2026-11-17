package dev.sqlvisual.engine;

/**
 * 두 컬럼 사이의 관계. from은 값을 참조하는 쪽(자식), to는 유일한 값을 가진 쪽(부모).
 *
 * @param matchRate 추정 관계일 때 자식 고유값 중 부모에 있는 비율(0~1), 그 외에는 null
 */
public record Relation(String id, Endpoint from, Endpoint to, Kind kind, Double matchRate) {

    public enum Kind { DECLARED, INFERRED, MANUAL }

    public record Endpoint(String table, String column) {
        @Override
        public String toString() {
            return table + "." + column;
        }
    }

    public static String idOf(Endpoint from, Endpoint to) {
        return from + "->" + to;
    }

    public static Relation of(Endpoint from, Endpoint to, Kind kind, Double matchRate) {
        return new Relation(idOf(from, to), from, to, kind, matchRate);
    }
}
