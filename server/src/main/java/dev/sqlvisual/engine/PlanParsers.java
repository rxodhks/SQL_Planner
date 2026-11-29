package dev.sqlvisual.engine;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** DB가 실제로 실행한 계획을 그대로 옮긴다. 단계 이름·값을 바꾸거나, 접거나, 빼지 않는다. */
final class PlanParsers {

    private PlanParsers() {
    }

    private static final ObjectMapper JSON = new ObjectMapper();

    // ---- DuckDB: EXPLAIN (ANALYZE, FORMAT json). 맨 위(쿼리 전체)의 children부터 연산자 나무다.

    static final String DUCK_SOURCE = "EXPLAIN (ANALYZE, FORMAT json)";
    private static final List<String> DUCK_COLUMNS = List.of("operator_cardinality", "Estimated Cardinality", "operator_rows_scanned",
            "operator_timing");

    static Plan duckDbAnalyze(String json) {
        JsonNode root;
        try {
            root = JSON.readTree(json);
        } catch (java.io.IOException e) {
            throw new SqlEngineException("실행 계획을 읽지 못했습니다: " + e.getMessage(), e);
        }
        List<PlanNode> nodes = new ArrayList<>();
        for (JsonNode child : root.path("children")) {
            duckNode(child, null, 0, nodes);
        }
        return new Plan(DUCK_SOURCE, DUCK_COLUMNS, nodes, json, false, List.of());
    }

    private static void duckNode(JsonNode n, Integer parent, int depth, List<PlanNode> out) {
        JsonNode info = n.path("extra_info");
        List<String> predicates = new ArrayList<>();
        info.fields().forEachRemaining(e -> {
            if (e.getKey().equals("Table") || e.getKey().equals("Estimated Cardinality")) {
                return;
            }
            predicates.add(e.getKey() + ": " + text(e.getValue()));
        });
        Map<String, Object> values = new LinkedHashMap<>();
        values.put("operator_cardinality", n.hasNonNull("operator_cardinality") ? n.get("operator_cardinality").asLong() : null);
        values.put("Estimated Cardinality", info.hasNonNull("Estimated Cardinality") ? info.get("Estimated Cardinality").asText() : null);
        values.put("operator_rows_scanned", n.hasNonNull("operator_rows_scanned") ? n.get("operator_rows_scanned").asLong() : null);
        values.put("operator_timing", n.hasNonNull("operator_timing") ? n.get("operator_timing").asDouble() : null);
        int id = out.size();
        // 이름 끝의 빈칸(DuckDB가 칸을 맞추려 붙인 것)만 걷어 낸다
        out.add(new PlanNode(id, parent, depth, n.path("operator_name").asText("").strip(),
                info.hasNonNull("Table") ? info.get("Table").asText() : null, List.copyOf(predicates), values));
        for (JsonNode c : n.path("children")) {
            duckNode(c, id, depth + 1, out);
        }
    }

    private static String text(JsonNode v) {
        if (v.isArray()) {
            List<String> items = new ArrayList<>();
            v.forEach(x -> items.add(x.asText()));
            return String.join(", ", items);
        }
        return v.asText();
    }
}
