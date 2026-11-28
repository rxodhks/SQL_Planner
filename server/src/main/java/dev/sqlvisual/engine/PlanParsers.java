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

    // ---- 오라클: 실행한 커서의 V$SQL_PLAN_STATISTICS_ALL 행과 DBMS_XPLAN.DISPLAY_CURSOR 원문.
    // 행: ID, PARENT_ID, DEPTH, OPERATION, OPTIONS, OBJECT_NAME, LAST_STARTS, CARDINALITY, LAST_OUTPUT_ROWS, LAST_ELAPSED_TIME, COST,
    //     ACCESS_PREDICATES, FILTER_PREDICATES

    static final String ORACLE_SOURCE = "DBMS_XPLAN.DISPLAY_CURSOR(sql_id, child, 'ALLSTATS LAST +COST +PREDICATE')";
    private static final List<String> ORACLE_COLUMNS = List.of("Starts", "E-Rows", "A-Rows", "A-Time(µs)", "Cost");

    static Plan oracleCursor(List<List<Object>> rows, List<String> xplan) {
        List<PlanNode> nodes = new ArrayList<>();
        for (List<Object> r : rows) {
            String operation = str(r.get(3));
            String options = str(r.get(4));
            List<String> predicates = new ArrayList<>();
            if (str(r.get(11)) != null) {
                predicates.add("access(" + str(r.get(11)) + ")");
            }
            if (str(r.get(12)) != null) {
                predicates.add("filter(" + str(r.get(12)) + ")");
            }
            Map<String, Object> values = new LinkedHashMap<>();
            values.put("Starts", number(r.get(6)));
            values.put("E-Rows", number(r.get(7)));
            values.put("A-Rows", number(r.get(8)));
            values.put("A-Time(µs)", number(r.get(9)));
            values.put("Cost", number(r.get(10)));
            Long parent = number(r.get(1));
            Long depth = number(r.get(2));
            nodes.add(new PlanNode(number(r.get(0)).intValue(), parent == null ? null : parent.intValue(),
                    depth == null ? 0 : depth.intValue(), options == null ? operation : operation + " " + options, str(r.get(5)),
                    List.copyOf(predicates), values));
        }
        return new Plan(ORACLE_SOURCE, ORACLE_COLUMNS, nodes, String.join("\n", xplan), false, List.of());
    }

    private static String str(Object o) {
        return o == null || o.toString().isBlank() ? null : o.toString();
    }

    private static Long number(Object o) {
        if (o == null) {
            return null;
        }
        if (o instanceof Number n) {
            return n.longValue();
        }
        try {
            return Long.parseLong(o.toString().strip());
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
