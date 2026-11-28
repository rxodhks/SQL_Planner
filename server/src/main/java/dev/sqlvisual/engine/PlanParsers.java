package dev.sqlvisual.engine;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** DB마다 다른 실행 계획 출력을 같은 나무 모양(PlanNode)으로 바꾼다. */
final class PlanParsers {

    private PlanParsers() {
    }

    // ---- H2: EXPLAIN이 돌려주는 SQL 원문. 테이블마다 다음 줄 주석에 읽는 방법(tableScan 또는 인덱스: 조건)이 있다.

    private static final String NAME = "(?:\"[^\"]+\"|[\\p{L}_][\\p{L}\\p{N}_$#]*)";
    private static final Pattern TABLE_LINE = Pattern.compile("^(\\s*)((?:(?:LEFT|RIGHT|FULL|INNER|CROSS|NATURAL)\\s+)?(?:OUTER\\s+)?JOIN|FROM|USING|DELETE\\s+FROM|UPDATE|INSERT\\s+INTO|MERGE\\s+INTO)\\s+("
            + NAME + "(?:\\." + NAME + ")*)(?:\\s.*)?$");
    private static final Pattern ACCESS_LINE = Pattern.compile("^\\s*/\\*\\s*([^\\s:*]+?)(?::\\s*(.*?))?\\s*\\*/\\)?\\s*$");

    static Plan h2(String text) {
        List<PlanNode> nodes = new ArrayList<>();
        String[] lines = text.split("\\R");
        String first = text.strip().split("\\s+", 2)[0].toUpperCase(Locale.ROOT);
        nodes.add(new PlanNode(0, null, 0, first, null, null, null, null, null));
        List<int[]> stack = new ArrayList<>(); // [depth, id]
        stack.add(new int[]{0, 0});
        for (int i = 0; i < lines.length; i++) {
            Matcher t = TABLE_LINE.matcher(lines[i]);
            if (!t.matches()) {
                continue;
            }
            int next = i + 1;
            while (next < lines.length && lines[next].isBlank()) {
                next++;
            }
            Matcher a = next < lines.length ? ACCESS_LINE.matcher(lines[next]) : null;
            if (a == null || !a.matches()) {
                continue; // 읽는 방법이 붙지 않은 줄(인라인 뷰의 원문 등)
            }
            int depth = t.group(1).length() / 4 + 1;
            String keyword = t.group(2).toUpperCase(Locale.ROOT).replaceAll("\\s+", " ");
            String table = last(t.group(3));
            String how = a.group(1);
            String condition = a.group(2);
            boolean full = how.endsWith(".tableScan");
            String index = full ? null : last(how);
            String operation = full ? "테이블 전체 읽기" : condition == null ? "인덱스 전체 읽기" : "인덱스로 찾기";
            if (keyword.endsWith("JOIN") || keyword.equals("USING")) {
                operation = keyword + " · " + operation;
            }
            String detail = full ? null : condition == null ? index : index + ": " + condition;
            while (stack.size() > 1 && stack.get(stack.size() - 1)[0] >= depth) {
                stack.remove(stack.size() - 1);
            }
            int id = nodes.size();
            nodes.add(new PlanNode(id, stack.get(stack.size() - 1)[1], depth, operation, table, detail, null, null,
                    full ? "FULL" : "INDEX"));
            stack.add(new int[]{depth, id});
        }
        return new Plan(nodes, text, false, false);
    }

    /** "PUBLIC"."O" → O, PUBLIC.O_CID → O_CID */
    private static String last(String dotted) {
        String[] parts = dotted.split("\\.(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)");
        String p = parts[parts.length - 1];
        return p.startsWith("\"") && p.endsWith("\"") ? p.substring(1, p.length() - 1) : p;
    }

    // ---- DuckDB: EXPLAIN (FORMAT json). 자식이 하나뿐인 PROJECTION(열만 고르는 단계)은 접는다.

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Map<String, String> DUCK_KEYS = new java.util.LinkedHashMap<>();

    static {
        DUCK_KEYS.put("Join Type", "조인");
        DUCK_KEYS.put("Conditions", "조인 조건");
        DUCK_KEYS.put("Filters", "조건");
        DUCK_KEYS.put("Groups", "묶음");
        DUCK_KEYS.put("Aggregates", "집계");
        DUCK_KEYS.put("Order By", "정렬");
    }

    static Plan duckDb(String json) {
        JsonNode roots;
        try {
            roots = JSON.readTree(json);
        } catch (java.io.IOException e) {
            throw new SqlEngineException("실행 계획을 읽지 못했습니다: " + e.getMessage(), e);
        }
        List<PlanNode> nodes = new ArrayList<>();
        for (JsonNode root : roots.isArray() ? roots : JSON.createArrayNode().add(roots)) {
            duckNode(root, null, 0, nodes);
        }
        return new Plan(nodes, null, false, true);
    }

    private static void duckNode(JsonNode n, Integer parent, int depth, List<PlanNode> out) {
        String name = n.path("name").asText("").strip();
        JsonNode children = n.path("children");
        if (name.equals("PROJECTION") && children.size() == 1) {
            duckNode(children.get(0), parent, depth, out);
            return;
        }
        JsonNode info = n.path("extra_info");
        String table = info.hasNonNull("Table") ? info.get("Table").asText() : null;
        String type = info.path("Type").asText("");
        String access = type.equals("Sequential Scan") ? "FULL" : type.equals("Index Scan") ? "INDEX" : null;
        List<String> parts = new ArrayList<>();
        DUCK_KEYS.forEach((key, label) -> {
            JsonNode v = info.get(key);
            if (v == null || v.isNull()) {
                return;
            }
            String s;
            if (v.isArray()) {
                List<String> items = new ArrayList<>();
                v.forEach(x -> items.add(x.asText()));
                s = String.join(", ", items);
            } else {
                s = v.asText();
            }
            if (!s.isBlank()) {
                parts.add(label + ": " + s);
            }
        });
        Long rows = null;
        if (info.hasNonNull("Estimated Cardinality")) {
            try {
                rows = Long.parseLong(info.get("Estimated Cardinality").asText().strip());
            } catch (NumberFormatException ignored) {
                // 어림한 수가 아니면 비워 둔다
            }
        }
        int id = out.size();
        out.add(new PlanNode(id, parent, depth, name, table, parts.isEmpty() ? null : String.join(" · ", parts), rows, null, access));
        for (JsonNode c : children) {
            duckNode(c, id, depth + 1, out);
        }
    }

    // ---- 오라클: PLAN_TABLE의 행(ID, PARENT_ID, DEPTH, OPERATION, OPTIONS, OBJECT_NAME, COST, CARDINALITY, ACCESS_PREDICATES, FILTER_PREDICATES)

    static Plan oracle(List<List<Object>> rows) {
        List<PlanNode> nodes = new ArrayList<>();
        for (List<Object> r : rows) {
            String operation = text(r.get(3));
            String options = text(r.get(4));
            String op = options == null ? operation : operation + " " + options;
            List<String> parts = new ArrayList<>();
            if (text(r.get(8)) != null) {
                parts.add("찾는 조건: " + text(r.get(8)));
            }
            if (text(r.get(9)) != null) {
                parts.add("거르는 조건: " + text(r.get(9)));
            }
            String access = null;
            String upper = op.toUpperCase(Locale.ROOT);
            if (upper.startsWith("INDEX") || upper.contains("BY INDEX ROWID") || upper.contains("BY GLOBAL INDEX ROWID")
                    || upper.contains("BY LOCAL INDEX ROWID")) {
                access = "INDEX";
            } else if (upper.endsWith("ACCESS FULL") || upper.endsWith("ACCESS STORAGE FULL")) {
                access = "FULL";
            }
            Long parent = number(r.get(1));
            nodes.add(new PlanNode(number(r.get(0)).intValue(), parent == null ? null : parent.intValue(),
                    number(r.get(2)) == null ? 0 : number(r.get(2)).intValue(), op, text(r.get(5)),
                    parts.isEmpty() ? null : String.join(" · ", parts), number(r.get(7)), number(r.get(6)), access));
        }
        return new Plan(nodes, null, true, true);
    }

    private static String text(Object o) {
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
