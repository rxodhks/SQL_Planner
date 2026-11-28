package dev.sqlvisual.engine;

import java.util.List;
import java.util.Map;

/**
 * DB가 실제로 실행한 계획의 한 단계. 이름과 값은 DB가 준 그대로다(바꾸거나 계산해 넣지 않는다).
 * parent: 위 단계의 id(맨 위는 null). predicates: 조건 등 DB가 붙인 설명(오라클 access(…)/filter(…), DuckDB extra_info "키: 값").
 * values: Plan.columns의 이름마다 DB가 준 값(없으면 null).
 */
public record PlanNode(int id, Integer parent, int depth, String operation, String object, List<String> predicates,
                       Map<String, Object> values) {
}
