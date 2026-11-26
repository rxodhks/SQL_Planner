package dev.sqlvisual.engine;

import java.util.List;

/**
 * 테이블의 규칙: 기본 키, UNIQUE 묶음, 컬럼마다 NULL 허용·기본값·종류.
 * DML 미리보기가 실행하지 않고도 DB가 거절할 문장(키가 겹침, NOT NULL에 NULL, 숫자 자리에 글자)을 알려 준다.
 */
public record TableRules(List<String> primaryKey, List<List<String>> uniqueKeys, List<RuleColumn> columns) {

    /** kind: 값의 종류(NUMBER·DATE·TEXT·OTHER). hasDefault: 기본값이나 자동 증가가 있는지 */
    public record RuleColumn(String name, boolean nullable, boolean hasDefault, Kind kind) {
    }

    public enum Kind { NUMBER, DATE, TEXT, OTHER }

    public RuleColumn column(String name) {
        return columns.stream().filter(c -> c.name().equalsIgnoreCase(name)).findFirst().orElse(null);
    }
}
