package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.JdbcEngine;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * 데이터 변경 미리보기. INSERT·UPDATE·DELETE를 같은 조건의 조회로 바꿔 DB에 묻는다.
 * 실제로 실행했다가 되돌리지 않으므로 트리거·시퀀스 같은 부작용이 없고 데이터도 바뀌지 않는다.
 * 조건 판정과 새 값 계산은 DB가 한다.
 */
@Service
public class DmlPreviewService {

    /** 보여 줄 행 수 */
    static final int ROWS = 5;

    public record SetItem(String column, String expr) {
    }

    /** INSERT는 values(행마다 식 목록) 또는 select 중 하나. columns를 비우면 테이블의 모든 컬럼 순서. */
    public record DmlRequest(String kind, String table, String alias, String where, List<SetItem> sets,
                             List<String> columns, List<List<String>> values, String select) {
    }

    /**
     * before: 지금 행(DELETE·UPDATE), after: 바뀐 뒤 행(UPDATE는 before와 같은 순서, INSERT는 새 행).
     * changed: UPDATE가 바꾸는 컬럼, omitted: INSERT에서 값을 주지 않은 컬럼(기본값).
     * total: 바뀌는 전체 행 수, whole: 조건 없이 모든 행에 적용되는지.
     */
    public record DmlPreview(String kind, String table, List<String> columns, List<List<Object>> before,
                             List<List<Object>> after, List<String> changed, List<String> omitted, long total,
                             boolean whole) {
    }

    private final EngineManager manager;

    public DmlPreviewService(EngineManager manager) {
        this.manager = manager;
    }

    public DmlPreview preview(DmlRequest req) {
        String kind = req.kind() == null ? "" : req.kind().trim().toUpperCase(Locale.ROOT);
        SqlEngine engine = manager.current();
        TableInfo t = SampleService.findTable(engine.listTables(), req.table());
        List<String> columns = t.columns().stream().map(TableInfo.Column::name).toList();
        String quoted = JdbcEngine.quote(t.name());
        String a = req.alias() == null || req.alias().isBlank() ? quoted : WhereGuard.alias(req.alias());
        boolean judged = req.where() != null && !req.where().isBlank();
        if (judged) {
            WhereGuard.check(req.where());
        }
        String where = judged ? " WHERE (" + req.where() + "\n)" : "";
        String from = " FROM " + quoted + " " + a + where;
        return switch (kind) {
            case "DELETE" -> {
                QueryResult r = run(engine, "SELECT " + a + ".*" + from, ROWS);
                yield new DmlPreview(kind, t.name(), columns, r.rows(), List.of(), List.of(), List.of(),
                        count(engine, "SELECT COUNT(*)" + from), !judged);
            }
            case "UPDATE" -> update(engine, t, columns, a, from, judged, req.sets());
            case "INSERT" -> insert(engine, t, columns, req);
            default -> throw new SqlEngineException("미리보기는 INSERT, UPDATE, DELETE만 됩니다");
        };
    }

    private DmlPreview update(SqlEngine engine, TableInfo t, List<String> columns, String a, String from, boolean judged,
                              List<SetItem> sets) {
        if (sets == null || sets.isEmpty()) {
            throw new SqlEngineException("SET으로 바꿀 컬럼이 없습니다");
        }
        List<String> changed = new ArrayList<>();
        StringBuilder select = new StringBuilder("SELECT " + a + ".*");
        for (int i = 0; i < sets.size(); i++) {
            SetItem set = sets.get(i);
            changed.add(SampleService.findColumn(t, set.column()));
            checked(set.expr(), "SET " + set.column() + " = 뒤의 값이 비어 있습니다");
            select.append(", (").append(set.expr()).append("\n) AS \"SQLP_S").append(i + 1).append('"');
        }
        QueryResult r = run(engine, select + from, ROWS);
        List<List<Object>> before = new ArrayList<>();
        List<List<Object>> after = new ArrayList<>();
        int n = columns.size();
        for (List<Object> row : r.rows()) {
            List<Object> old = row.subList(0, n);
            List<Object> next = new ArrayList<>(old);
            for (int i = 0; i < changed.size(); i++) {
                next.set(columns.indexOf(changed.get(i)), row.get(n + i));
            }
            before.add(old);
            after.add(next);
        }
        return new DmlPreview("UPDATE", t.name(), columns, before, after, changed, List.of(),
                count(engine, "SELECT COUNT(*)" + from), !judged);
    }

    private DmlPreview insert(SqlEngine engine, TableInfo t, List<String> columns, DmlRequest req) {
        List<String> target = new ArrayList<>();
        if (req.columns() == null || req.columns().isEmpty()) {
            target.addAll(columns);
        } else {
            for (String c : req.columns()) {
                target.add(SampleService.findColumn(t, c));
            }
        }
        List<String> omitted = columns.stream().filter(c -> !target.contains(c)).toList();
        List<List<Object>> after = new ArrayList<>();
        long total;
        if (req.select() != null && !req.select().isBlank()) {
            WhereGuard.check(req.select());
            String inner = "(" + req.select() + "\n) x";
            QueryResult r = run(engine, "SELECT * FROM " + inner, ROWS);
            if (!r.columns().isEmpty() && r.columns().size() != target.size()) {
                throw new SqlEngineException("SELECT 결과 " + r.columns().size() + "개와 컬럼 " + target.size() + "개의 수가 다릅니다");
            }
            for (List<Object> row : r.rows()) {
                after.add(place(columns, target, row));
            }
            total = count(engine, "SELECT COUNT(*) FROM " + inner);
        } else {
            List<List<String>> values = req.values() == null ? List.of() : req.values();
            if (values.isEmpty()) {
                throw new SqlEngineException("VALUES나 SELECT로 넣을 값이 없습니다");
            }
            for (int r = 0; r < values.size(); r++) {
                List<String> row = values.get(r);
                if (row.size() != target.size()) {
                    throw new SqlEngineException("값 " + row.size() + "개와 컬럼 " + target.size() + "개의 수가 다릅니다");
                }
                if (r >= ROWS) {
                    continue;
                }
                List<String> cols = new ArrayList<>();
                for (int i = 0; i < row.size(); i++) {
                    checked(row.get(i), target.get(i) + "에 넣을 값이 비어 있습니다");
                    cols.add("(" + row.get(i) + "\n) AS \"SQLP_V" + (i + 1) + '"');
                }
                QueryResult v = run(engine, "SELECT " + String.join(", ", cols) + " FROM " + engine.oneRow(), 1);
                after.add(place(columns, target, v.rows().get(0)));
            }
            total = values.size();
        }
        return new DmlPreview("INSERT", t.name(), columns, List.of(), after, List.of(), omitted, total, false);
    }

    // ── 구조를 바꾸는 문장(ALTER TABLE …) 미리보기: 실행하지 않고 DB에 묻는다 ───────────────

    /** ADD 컬럼: 기존 행에 들어갈 값(DEFAULT 식이 없으면 NULL) */
    public record AddColumnRequest(String table, String defaultValue) {
    }

    /** rows: 테이블 앞쪽 행, value: 새 컬럼에 들어갈 값, total: 전체 행 수 */
    public record AddColumnPreview(String table, List<String> columns, List<List<Object>> rows, Object value, long total) {
    }

    /** kind: PRIMARY, UNIQUE, CHECK, NOT_NULL, FOREIGN */
    public record ConstraintRequest(String table, String kind, List<String> columns, String check, String refTable,
                                    List<String> refColumns) {
    }

    /** rows: 제약을 어기는 행(앞쪽 ROWS행), violating: 어기는 행 수, total: 전체 행 수 */
    public record ConstraintPreview(String table, List<String> columns, List<List<Object>> rows, long violating, long total) {
    }

    public AddColumnPreview addColumn(AddColumnRequest req) {
        SqlEngine engine = manager.current();
        TableInfo t = SampleService.findTable(engine.listTables(), req.table());
        String quoted = JdbcEngine.quote(t.name());
        Object value = null;
        if (req.defaultValue() != null && !req.defaultValue().isBlank()) {
            checked(req.defaultValue(), "DEFAULT 값이 비어 있습니다");
            value = run(engine, "SELECT (" + req.defaultValue() + "\n) AS \"SQLP_D\" FROM " + engine.oneRow(), 1).rows().get(0).get(0);
        }
        QueryResult r = run(engine, "SELECT * FROM " + quoted, ROWS);
        return new AddColumnPreview(t.name(), t.columns().stream().map(TableInfo.Column::name).toList(), r.rows(), value,
                count(engine, "SELECT COUNT(*) FROM " + quoted));
    }

    public ConstraintPreview constraint(ConstraintRequest req) {
        SqlEngine engine = manager.current();
        List<TableInfo> tables = engine.listTables();
        TableInfo t = SampleService.findTable(tables, req.table());
        String quoted = JdbcEngine.quote(t.name());
        String kind = req.kind() == null ? "" : req.kind().trim().toUpperCase(Locale.ROOT);
        List<String> cols = new ArrayList<>();
        for (String c : req.columns() == null ? List.<String>of() : req.columns()) {
            cols.add(JdbcEngine.quote(SampleService.findColumn(t, c)));
        }
        String bad;
        switch (kind) {
            case "PRIMARY", "UNIQUE" -> {
                if (cols.isEmpty()) {
                    throw new SqlEngineException("키 컬럼이 없습니다");
                }
                String list = String.join(", ", cols);
                List<String> own = cols.stream().map(c -> "t." + c).toList();
                String key = own.size() == 1 ? own.get(0) : "(" + String.join(", ", own) + ")";
                bad = key + " IN (SELECT " + list + " FROM " + quoted + " GROUP BY " + list + " HAVING COUNT(*) > 1)";
                if (kind.equals("PRIMARY")) {
                    bad += " OR " + String.join(" OR ", own.stream().map(c -> c + " IS NULL").toList());
                }
            }
            case "CHECK" -> {
                checked(req.check(), "CHECK 조건이 비어 있습니다");
                bad = "NOT (" + req.check() + "\n)";
            }
            case "NOT_NULL" -> {
                if (cols.isEmpty()) {
                    throw new SqlEngineException("NOT NULL로 바꿀 컬럼이 없습니다");
                }
                bad = String.join(" OR ", cols.stream().map(c -> "t." + c + " IS NULL").toList());
            }
            case "FOREIGN" -> {
                TableInfo parent = SampleService.findTable(tables, req.refTable());
                List<String> refs = new ArrayList<>();
                for (String c : req.refColumns() == null ? List.<String>of() : req.refColumns()) {
                    refs.add(JdbcEngine.quote(SampleService.findColumn(parent, c)));
                }
                if (cols.isEmpty() || refs.size() != cols.size()) {
                    throw new SqlEngineException("외래 키 컬럼과 참조 컬럼의 수가 같아야 합니다");
                }
                List<String> pairs = new ArrayList<>();
                List<String> present = new ArrayList<>();
                for (int i = 0; i < cols.size(); i++) {
                    pairs.add("p." + refs.get(i) + " = t." + cols.get(i));
                    present.add("t." + cols.get(i) + " IS NOT NULL");
                }
                bad = String.join(" AND ", present) + " AND NOT EXISTS (SELECT 1 FROM " + JdbcEngine.quote(parent.name())
                        + " p WHERE " + String.join(" AND ", pairs) + ")";
            }
            default -> throw new SqlEngineException("제약은 PRIMARY, UNIQUE, CHECK, NOT_NULL, FOREIGN 중 하나여야 합니다");
        }
        String from = " FROM " + quoted + " t WHERE " + bad;
        QueryResult r = run(engine, "SELECT t.*" + from, ROWS);
        return new ConstraintPreview(t.name(), t.columns().stream().map(TableInfo.Column::name).toList(), r.rows(),
                count(engine, "SELECT COUNT(*)" + from), count(engine, "SELECT COUNT(*) FROM " + quoted));
    }

    /** 넣을 값을 테이블 컬럼 순서로 놓는다. 값을 주지 않은 컬럼은 null(기본값). */
    private static List<Object> place(List<String> columns, List<String> target, List<Object> values) {
        List<Object> row = new ArrayList<>();
        for (String c : columns) {
            int i = target.indexOf(c);
            row.add(i < 0 ? null : values.get(i));
        }
        return row;
    }

    private static void checked(String expr, String emptyMessage) {
        if (expr == null || expr.isBlank()) {
            throw new SqlEngineException(emptyMessage);
        }
        WhereGuard.check(expr);
    }

    private static QueryResult run(SqlEngine engine, String sql, int maxRows) {
        return engine.execute(sql, maxRows, SampleService.TIMEOUT_SECONDS);
    }

    private static long count(SqlEngine engine, String sql) {
        return ((Number) run(engine, sql, 1).rows().get(0).get(0)).longValue();
    }
}
