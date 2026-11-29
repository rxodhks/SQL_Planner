package dev.sqlvisual.engine;

import java.util.List;

/**
 * DB가 실제로 실행하며 쓴 계획.
 * source: 계획을 얻은 방법(DB 명령). columns: 단계마다 보여 줄 값의 이름(DB가 쓰는 이름 그대로).
 * nodes: 위에서 아래로 나무를 펼친 순서(구조로 주지 않는 DB는 비어 있고 text만 있다). text: DB가 준 원문.
 * rolledBack: 데이터를 바꾸는 문장이라 실행한 뒤 되돌렸는지. notes: 덧붙일 사실(되돌려지지 않는 것 등).
 */
public record Plan(String source, List<String> columns, List<PlanNode> nodes, String text, boolean rolledBack, List<String> notes) {

    public Plan withNotes(List<String> more) {
        List<String> all = new java.util.ArrayList<>(notes);
        all.addAll(more);
        return new Plan(source, columns, nodes, text, rolledBack, List.copyOf(all));
    }
}
