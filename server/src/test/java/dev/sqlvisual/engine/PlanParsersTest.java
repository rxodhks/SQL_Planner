package dev.sqlvisual.engine;

import org.junit.jupiter.api.Test;


import static org.assertj.core.api.Assertions.assertThat;

/** DB가 실제로 실행한 계획을 그대로 옮긴다: 단계 이름·값을 바꾸거나 빼지 않는다. */
class PlanParsersTest {

    @Test
    void duckDbAnalyzeKeepsEveryOperatorWithItsActualAndEstimatedNumbers() {
        Plan p = PlanParsers.duckDbAnalyze("""
                {"latency": 0.0, "rows_returned": 0, "children": [{"operator_name": "EXPLAIN_ANALYZE", "operator_type": "EXPLAIN_ANALYZE", "operator_cardinality": 0, "operator_rows_scanned": 0, "operator_timing": 1.0749999999999999e-06, "extra_info": {}, "children": [{"operator_name": "PROJECTION", "operator_type": "PROJECTION", "operator_cardinality": 9, "operator_rows_scanned": 0, "operator_timing": 0.000206243, "extra_info": {"Projections": ["__internal_decompress_string(#0)", "#1"], "Estimated Cardinality": "8"}, "children": [{"operator_name": "HASH_GROUP_BY", "operator_type": "HASH_GROUP_BY", "operator_cardinality": 9, "operator_rows_scanned": 0, "operator_timing": 0.001462545, "extra_info": {"Groups": "#0", "Aggregates": "count_star()", "Estimated Cardinality": "8"}, "children": [{"operator_name": "PROJECTION", "operator_type": "PROJECTION", "operator_cardinality": 9, "operator_rows_scanned": 0, "operator_timing": 2.22e-07, "extra_info": {"Projections": "cid", "Estimated Cardinality": "200"}, "children": [{"operator_name": "PROJECTION", "operator_type": "PROJECTION", "operator_cardinality": 9, "operator_rows_scanned": 0, "operator_timing": 7.916e-06, "extra_info": {"Projections": "__internal_compress_string_uinteger(#0)", "Estimated Cardinality": "200"}, "children": [{"operator_name": "SEQ_SCAN ", "operator_type": "TABLE_SCAN", "operator_cardinality": 9, "operator_rows_scanned": 1000, "operator_timing": 3.9479e-05, "extra_info": {"Table": "o", "Type": "Sequential Scan", "Projections": "cid", "Filters": "amt>990", "Estimated Cardinality": "200"}, "children": []}]}]}]}]}]}]}""");
        assertThat(p.columns()).containsExactly("operator_cardinality", "Estimated Cardinality", "operator_rows_scanned", "operator_timing");
        // 접거나 빼지 않는다: EXPLAIN_ANALYZE와 PROJECTION까지 DB가 준 순서 그대로
        assertThat(p.nodes()).extracting(PlanNode::operation)
                .containsExactly("EXPLAIN_ANALYZE", "PROJECTION", "HASH_GROUP_BY", "PROJECTION", "PROJECTION", "SEQ_SCAN");
        assertThat(p.nodes()).extracting(PlanNode::depth).containsExactly(0, 1, 2, 3, 4, 5);
        PlanNode scan = p.nodes().get(5);
        assertThat(scan.object()).isEqualTo("o");
        assertThat(scan.parent()).isEqualTo(4);
        assertThat(scan.values().get("operator_cardinality")).isEqualTo(9L);
        assertThat(scan.values().get("operator_rows_scanned")).isEqualTo(1000L);
        assertThat(scan.values().get("Estimated Cardinality")).isEqualTo("200");
        assertThat(scan.values().get("operator_timing")).isInstanceOf(Double.class);
        // extra_info는 Table·Estimated Cardinality 말고 전부 이름 그대로
        assertThat(scan.predicates()).contains("Type: Sequential Scan", "Filters: amt>990");
        assertThat(p.nodes().get(2).predicates()).containsExactly("Groups: #0", "Aggregates: count_star()");
        assertThat(p.source()).isEqualTo("EXPLAIN (ANALYZE, FORMAT json)");
        assertThat(p.text()).contains("\"operator_name\"");
    }
}
