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

    // ── MERGE·INSERT ALL/FIRST 미리보기: 실행하지 않고 DB에 묻는다 ───────────────

    /**
     * MERGE INTO target USING source ON (on) WHEN MATCHED THEN UPDATE SET … [WHERE …] [DELETE WHERE …]
     * WHEN NOT MATCHED THEN INSERT (…) VALUES (…) [WHERE …]. source는 테이블 이름, sourceSubquery는 USING (SELECT …).
     */
    public record MergeRequest(String target, String targetAlias, String source, String sourceSubquery, String sourceAlias,
                               String on, List<SetItem> sets, String updateWhere, String deleteWhere,
                               List<String> insertColumns, List<String> insertValues, String insertWhere) {
    }

    /**
     * before·after: 짝이 맞아 바뀌는 행(앞쪽), deleted: 그 행이 DELETE WHERE로 지워지는지(없으면 null),
     * inserted: 짝이 없어 새로 들어가는 행(테이블 컬럼 순서), omitted: 값을 주지 않은 컬럼.
     * duplicateTargets: 원본의 두 행 이상과 짝이 맞는 대상 행 수. 0보다 크면 DB가 MERGE를 거부한다(오라클 ORA-30926).
     */
    public record MergePreview(String table, List<String> columns, List<List<Object>> before, List<List<Object>> after,
                               List<Boolean> deleted, List<String> changed, long updatedTotal, Long deletedTotal,
                               List<List<Object>> inserted, List<String> omitted, long insertedTotal, long duplicateTargets) {
    }

    public MergePreview merge(MergeRequest req) {
        SqlEngine engine = manager.current();
        List<TableInfo> tables = engine.listTables();
        TableInfo t = SampleService.findTable(tables, req.target());
        List<String> columns = t.columns().stream().map(TableInfo.Column::name).toList();
        String ta = req.targetAlias() == null || req.targetAlias().isBlank() ? JdbcEngine.quote(t.name()) : WhereGuard.alias(req.targetAlias());
        String target = JdbcEngine.quote(t.name()) + " " + ta;
        String sa;
        String source;
        if (req.sourceSubquery() != null && !req.sourceSubquery().isBlank()) {
            source = "(" + FromChain.checkedSubquery(req.sourceSubquery()) + "\n)";
            sa = req.sourceAlias() == null || req.sourceAlias().isBlank() ? "\"SQLP_SRC\"" : WhereGuard.alias(req.sourceAlias());
        } else {
            TableInfo src = SampleService.findTable(tables, req.source());
            source = JdbcEngine.quote(src.name());
            sa = req.sourceAlias() == null || req.sourceAlias().isBlank() ? source : WhereGuard.alias(req.sourceAlias());
        }
        source += " " + sa;
        checked(req.on(), "ON 조건이 비어 있습니다");
        String on = "(" + req.on() + "\n)";

        // 짝이 맞는 행: 원래 값(SQLP_O…)과 바뀐 값(원래 컬럼 이름)을 함께 만든 뒤, DELETE WHERE는 바뀐 값으로 판정한다.
        List<SetItem> sets = req.sets() == null ? List.of() : req.sets();
        List<String> changed = new ArrayList<>();
        List<List<Object>> before = new ArrayList<>();
        List<List<Object>> after = new ArrayList<>();
        List<Boolean> deleted = null;
        long updatedTotal = 0;
        Long deletedTotal = null;
        long duplicateTargets = 0;
        if (!sets.isEmpty()) {
            List<String> exprs = new ArrayList<>();
            for (SetItem set : sets) {
                changed.add(SampleService.findColumn(t, set.column()));
                checked(set.expr(), "SET " + set.column() + " = 뒤의 값이 비어 있습니다");
                exprs.add(set.expr());
            }
            StringBuilder inner = new StringBuilder("SELECT ");
            for (int i = 0; i < columns.size(); i++) {
                inner.append(ta).append('.').append(JdbcEngine.quote(columns.get(i))).append(" AS \"SQLP_O").append(i + 1).append("\", ");
            }
            for (int i = 0; i < columns.size(); i++) {
                int k = changed.indexOf(columns.get(i));
                inner.append(k < 0 ? ta + "." + JdbcEngine.quote(columns.get(i)) : "(" + exprs.get(k) + "\n)")
                        .append(" AS ").append(JdbcEngine.quote(columns.get(i))).append(i + 1 < columns.size() ? ", " : "");
            }
            inner.append(" FROM ").append(target).append(" JOIN ").append(source).append(" ON ").append(on);
            boolean filtered = req.updateWhere() != null && !req.updateWhere().isBlank();
            if (filtered) {
                checked(req.updateWhere(), "WHERE 조건이 비어 있습니다");
                inner.append(" WHERE (").append(req.updateWhere()).append("\n)");
            }
            boolean deleting = req.deleteWhere() != null && !req.deleteWhere().isBlank();
            if (deleting) {
                checked(req.deleteWhere(), "DELETE WHERE 조건이 비어 있습니다");
            }
            String outer = "SELECT " + ta + ".*" + (deleting ? ", CASE WHEN (" + req.deleteWhere() + "\n) THEN 1 ELSE 0 END AS \"SQLP_DEL\"" : "")
                    + " FROM (" + inner + ") " + ta;
            QueryResult r = run(engine, outer, ROWS);
            int n = columns.size();
            if (deleting) {
                deleted = new ArrayList<>();
            }
            for (List<Object> row : r.rows()) {
                before.add(row.subList(0, n));
                after.add(row.subList(n, 2 * n));
                if (deleting) {
                    deleted.add(((Number) row.get(2 * n)).intValue() == 1);
                }
            }
            updatedTotal = count(engine, "SELECT COUNT(*) FROM (" + inner + ") " + ta);
            // 대상 한 행에 원본 여러 행이 짝지어지면 어느 값으로 바꿀지 정할 수 없어 DB가 거부한다.
            String pairs = "SELECT COUNT(*) FROM " + source + " WHERE " + on
                    + (filtered ? " AND (" + req.updateWhere() + "\n)" : "");
            duplicateTargets = count(engine, "SELECT COUNT(*) FROM " + target + " WHERE (" + pairs + ") > 1");
            if (deleting) {
                deletedTotal = count(engine, "SELECT COUNT(*) FROM (" + inner + ") " + ta + " WHERE (" + req.deleteWhere() + "\n)");
            }
        }

        // 짝이 없는 원본 행: 새로 들어간다.
        List<List<Object>> inserted = new ArrayList<>();
        List<String> omitted = List.of();
        long insertedTotal = 0;
        List<String> values = req.insertValues() == null ? List.of() : req.insertValues();
        if (!values.isEmpty()) {
            List<String> targetCols = new ArrayList<>();
            if (req.insertColumns() == null || req.insertColumns().isEmpty()) {
                targetCols.addAll(columns);
            } else {
                for (String c : req.insertColumns()) {
                    targetCols.add(SampleService.findColumn(t, c));
                }
            }
            if (targetCols.size() != values.size()) {
                throw new SqlEngineException("INSERT 값 " + values.size() + "개와 컬럼 " + targetCols.size() + "개의 수가 다릅니다");
            }
            omitted = columns.stream().filter(c -> !targetCols.contains(c)).toList();
            List<String> exprs = new ArrayList<>();
            for (int i = 0; i < values.size(); i++) {
                checked(values.get(i), targetCols.get(i) + "에 넣을 값이 비어 있습니다");
                exprs.add("(" + values.get(i) + "\n) AS \"SQLP_V" + (i + 1) + '"');
            }
            String where = " FROM " + source + " WHERE NOT EXISTS (SELECT 1 FROM " + target + " WHERE " + on + ")";
            if (req.insertWhere() != null && !req.insertWhere().isBlank()) {
                checked(req.insertWhere(), "WHERE 조건이 비어 있습니다");
                where += " AND (" + req.insertWhere() + "\n)";
            }
            for (List<Object> row : run(engine, "SELECT " + String.join(", ", exprs) + where, ROWS).rows()) {
                inserted.add(place(columns, targetCols, row));
            }
            insertedTotal = count(engine, "SELECT COUNT(*)" + where);
        }
        return new MergePreview(t.name(), columns, before, after, deleted, changed, updatedTotal, deletedTotal, inserted, omitted,
                insertedTotal, duplicateTargets);
    }

    /** INSERT ALL·FIRST의 INTO 하나. when이 null이면 조건 없음(조건부 문장에서는 ELSE). values가 비면 SELECT 컬럼 그대로. */
    public record InsertBranch(String when, String table, List<String> columns, List<String> values) {
    }

    /** mode: ALL 또는 FIRST */
    public record InsertMultiRequest(String mode, String select, List<InsertBranch> branches) {
    }

    public record BranchPreview(String table, List<String> columns, List<List<Object>> rows, List<String> omitted, long total) {
    }

    public record InsertMultiPreview(long sourceTotal, List<BranchPreview> branches) {
    }

    public InsertMultiPreview insertMulti(InsertMultiRequest req) {
        SqlEngine engine = manager.current();
        List<TableInfo> tables = engine.listTables();
        String mode = req.mode() == null ? "ALL" : req.mode().trim().toUpperCase(Locale.ROOT);
        if (!mode.equals("ALL") && !mode.equals("FIRST")) {
            throw new SqlEngineException("INSERT ALL 또는 INSERT FIRST여야 합니다");
        }
        String sq = "(" + FromChain.checkedSubquery(req.select()) + "\n) \"SQLP_SQ\"";
        List<InsertBranch> branches = req.branches() == null ? List.of() : req.branches();
        if (branches.isEmpty()) {
            throw new SqlEngineException("INTO가 없습니다");
        }
        boolean conditional = branches.stream().anyMatch(b -> b.when() != null && !b.when().isBlank());
        List<String> earlier = new ArrayList<>();
        List<String> allWhens = new ArrayList<>();
        for (InsertBranch b : branches) {
            if (b.when() != null && !b.when().isBlank()) {
                checked(b.when(), "WHEN 조건이 비어 있습니다");
                allWhens.add("CASE WHEN (" + b.when() + "\n) THEN 1 ELSE 0 END = 0");
            }
        }
        List<BranchPreview> out = new ArrayList<>();
        for (InsertBranch b : branches) {
            TableInfo t = SampleService.findTable(tables, b.table());
            List<String> columns = t.columns().stream().map(TableInfo.Column::name).toList();
            List<String> targetCols = new ArrayList<>();
            if (b.columns() == null || b.columns().isEmpty()) {
                targetCols.addAll(columns);
            } else {
                for (String c : b.columns()) {
                    targetCols.add(SampleService.findColumn(t, c));
                }
            }
            List<String> values = b.values() == null ? List.of() : b.values();
            String select;
            if (values.isEmpty()) {
                select = "SELECT \"SQLP_SQ\".*";
            } else {
                if (values.size() != targetCols.size()) {
                    throw new SqlEngineException(t.name() + ": 값 " + values.size() + "개와 컬럼 " + targetCols.size() + "개의 수가 다릅니다");
                }
                List<String> exprs = new ArrayList<>();
                for (int i = 0; i < values.size(); i++) {
                    checked(values.get(i), targetCols.get(i) + "에 넣을 값이 비어 있습니다");
                    exprs.add("(" + values.get(i) + "\n) AS \"SQLP_V" + (i + 1) + '"');
                }
                select = "SELECT " + String.join(", ", exprs);
            }
            List<String> conds = new ArrayList<>();
            boolean hasWhen = b.when() != null && !b.when().isBlank();
            if (hasWhen) {
                conds.add("(" + b.when() + "\n)");
                if (mode.equals("FIRST")) {
                    conds.addAll(earlier);
                }
            } else if (conditional) {
                conds.addAll(allWhens);
            }
            String where = " FROM " + sq + (conds.isEmpty() ? "" : " WHERE " + String.join(" AND ", conds));
            QueryResult r = run(engine, select + where, ROWS);
            if (!values.isEmpty() || r.columns().size() == targetCols.size()) {
                List<List<Object>> rows = new ArrayList<>();
                for (List<Object> row : r.rows()) {
                    rows.add(place(columns, targetCols, row));
                }
                out.add(new BranchPreview(t.name(), columns, rows, columns.stream().filter(c -> !targetCols.contains(c)).toList(),
                        count(engine, "SELECT COUNT(*)" + where)));
            } else {
                throw new SqlEngineException(t.name() + ": SELECT 결과 " + r.columns().size() + "개와 컬럼 " + targetCols.size() + "개의 수가 다릅니다");
            }
            if (hasWhen) {
                earlier.add("CASE WHEN (" + b.when() + "\n) THEN 1 ELSE 0 END = 0");
            }
        }
        return new InsertMultiPreview(count(engine, "SELECT COUNT(*) FROM " + sq), out);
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
