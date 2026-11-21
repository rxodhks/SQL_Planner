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

/**
 * 타이핑 중 캔버스에 놓을 대표 행을 고른다.
 * 화면이 보낸 이름은 테이블 목록과 대조해 실제 이름으로 바꾸고, SQL은 여기서만 만든다(SELECT만).
 * 커밋하지 않으므로 커밋 전 변경도 그대로 보인다.
 */
@Service
public class SampleService {

    static final int ROWS = 5;
    static final int UNMATCHED = 2;
    static final int TIMEOUT_SECONDS = 3;
    /** 짝을 볼 후보는 각 테이블의 앞쪽 이만큼. 짝이 있는지는 상대 테이블 전체와 비교한다. */
    static final int CANDIDATES = 200;

    /**
     * keep: 조건(WHERE)이 있을 때 행마다 DB가 판정한 통과 여부. 조건이 없으면 null.
     * rank: ORDER BY가 있을 때 행마다 DB가 정한 순위(0부터, 같은 값은 같은 순위). 없으면 null.
     * values: SELECT 식을 보냈을 때 행마다 DB가 계산한 값(식 순서대로). 없으면 null.
     */
    public record TableSample(String table, List<String> columns, List<List<Object>> rows, List<Boolean> keep,
                              List<Integer> rank, List<List<Object>> values) {
    }

    /** ORDER BY 항목 하나. dir은 ASC/DESC, nulls는 FIRST/LAST, 비우면 DB 기본값. */
    public record OrderItem(String expr, String dir, String nulls) {
    }

    public record Side(String table, List<String> columns) {
    }

    public record Pair(List<Object> left, List<Object> right, Boolean keep, Integer rank, List<Object> values) {
    }

    /** 순위(rank)는 짝 있는 행과 짝 없는 행을 한 줄로 세운 순서다. 합친 결과의 순서와 같다. */
    public record JoinSample(Side left, Side right, List<Pair> matched,
                             List<List<Object>> leftOnly, List<List<Object>> rightOnly,
                             List<Boolean> leftOnlyKeep, List<Boolean> rightOnlyKeep,
                             List<Integer> leftOnlyRank, List<Integer> rightOnlyRank,
                             List<List<Object>> leftOnlyValues, List<List<Object>> rightOnlyValues) {
    }

    /** 판정 열 이름. 사용자 컬럼과 겹치지 않게 붙인다. */
    private static final String KEEP = "\"SQLP_KEEP\"";
    private static final String RANK = "\"SQLP_RANK\"";
    /** 순서를 정하려고 모아 보는 행의 최대 수 */
    static final int ORDER_UNIVERSE = 5000;

    private final EngineManager manager;

    public SampleService(EngineManager manager) {
        this.manager = manager;
    }

    public TableSample table(String name) {
        return table(name, null, null, null);
    }

    public TableSample table(String name, String where, String alias) {
        return table(name, where, alias, null);
    }

    /**
     * 테이블의 대표 행. 조건이 있으면 같은 행에 대해 조건 통과 여부를, ORDER BY가 있으면 그 행들 사이의 순위를
     * DB가 판정한다. alias는 조건·정렬에서 테이블을 부르는 이름(별칭 또는 쓴 그대로의 테이블 이름).
     */
    public TableSample table(String name, String where, String alias, List<OrderItem> orderBy) {
        return table(name, where, alias, orderBy, null);
    }

    /** select가 있으면 같은 대표 행마다 SELECT 식의 값도 DB가 계산한다. */
    public TableSample table(String name, String where, String alias, List<OrderItem> orderBy, List<String> select) {
        SqlEngine engine = manager.current();
        TableInfo t = findTable(engine.listTables(), name);
        String quoted = JdbcEngine.quote(t.name());
        boolean judged = where != null && !where.isBlank();
        boolean ordered = orderBy != null && !orderBy.isEmpty();
        boolean computed = select != null && !select.isEmpty();
        if (!judged && !ordered && !computed) {
            QueryResult r = run(engine, "SELECT * FROM " + quoted, ROWS);
            return new TableSample(t.name(), r.columns(), r.rows(), null, null, null);
        }
        if (judged) {
            WhereGuard.check(where);
        }
        String order = ordered ? orderClause(orderBy, null) : null;
        String a = alias == null || alias.isBlank() ? quoted : WhereGuard.alias(alias);
        StringBuilder sql = new StringBuilder("SELECT " + a + ".*");
        if (judged) {
            sql.append(", ").append(keepColumn(where));
        }
        String values = computed ? valueColumns(select) : "";
        sql.append(values.isEmpty() ? "" : ", " + values);
        if (ordered) {
            sql.append(", DENSE_RANK() OVER (ORDER BY ").append(order).append(") - 1 AS ").append(RANK);
        }
        QueryResult r = run(engine, sql + " FROM " + engine.firstRows(quoted, ROWS) + " " + a, ROWS);
        Part part = part(r, judged, computed ? select.size() : 0, ordered ? 1 : 0);
        List<Integer> rank = ordered ? part.keys.stream().map(k -> ((Number) k.get(0)).intValue()).toList() : null;
        return new TableSample(t.name(), part.columns, part.rows, judged ? part.keep : null, rank,
                computed ? part.values : null);
    }

    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn) {
        return join(leftName, rightName, leftColumn, rightColumn, null, null, null, null);
    }

    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn,
                           String where, String leftAlias, String rightAlias) {
        return join(leftName, rightName, leftColumn, rightColumn, where, leftAlias, rightAlias, null);
    }

    /**
     * 짝 있는 행과 없는 행이 섞이도록 고른다.
     * 왼쪽에서 짝 없는 행 최대 2행, 남은 자리(5행까지)는 실제 INNER JOIN 결과,
     * 오른쪽에서 짝 없는 행 최대 2행.
     * 인덱스 없는 큰 테이블(가져온 CSV)에서도 빠르도록 후보는 앞쪽 CANDIDATES행으로 한정한다.
     * 짝 여부는 상대 테이블 전체와 비교하므로 보여 주는 짝·짝 없음은 실제와 같다.
     * 조건이 있으면 사용자가 쓴 별칭으로 테이블을 부르고, 짝 없는 행은 상대 열이 NULL인 채로 판정한다.
     */
    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn,
                           String where, String leftAlias, String rightAlias, List<OrderItem> orderBy) {
        return join(leftName, rightName, leftColumn, rightColumn, where, leftAlias, rightAlias, orderBy, null);
    }

    /** select가 있으면 짝 있는 행·짝 없는 행마다 SELECT 식의 값도 DB가 계산한다(짝 없는 쪽 열은 NULL인 채로). */
    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn,
                           String where, String leftAlias, String rightAlias, List<OrderItem> orderBy,
                           List<String> select) {
        SqlEngine engine = manager.current();
        List<TableInfo> tables = engine.listTables();
        TableInfo left = findTable(tables, leftName);
        TableInfo right = findTable(tables, rightName);
        String lc = JdbcEngine.quote(findColumn(left, leftColumn));
        String rc = JdbcEngine.quote(findColumn(right, rightColumn));
        String lt = JdbcEngine.quote(left.name());
        String rt = JdbcEngine.quote(right.name());
        String leftHead = engine.firstRows(lt, CANDIDATES);
        String rightHead = engine.firstRows(rt, CANDIDATES);

        boolean judged = where != null && !where.isBlank();
        boolean ordered = orderBy != null && !orderBy.isEmpty();
        boolean computed = select != null && !select.isEmpty();
        if (!judged && !ordered && !computed) {
            QueryResult leftOnly = run(engine, "SELECT l.* FROM " + leftHead + " l WHERE NOT EXISTS (SELECT 1 FROM " + rt
                    + " r WHERE r." + rc + " = l." + lc + ")", UNMATCHED);
            QueryResult rightOnly = run(engine, "SELECT r.* FROM " + rightHead + " r WHERE NOT EXISTS (SELECT 1 FROM " + lt
                    + " l WHERE l." + lc + " = r." + rc + ")", UNMATCHED);
            int room = ROWS - leftOnly.rows().size();
            QueryResult pairs = run(engine, "SELECT l.*, r.* FROM " + leftHead + " l INNER JOIN " + rt + " r ON l." + lc
                    + " = r." + rc, room);
            int at = leftOnly.columns().size();
            List<Pair> matched = new ArrayList<>();
            for (List<Object> row : pairs.rows()) {
                matched.add(new Pair(row.subList(0, at), row.subList(at, row.size()), null, null, null));
            }
            return new JoinSample(new Side(left.name(), leftOnly.columns()), new Side(right.name(), rightOnly.columns()),
                    matched, leftOnly.rows(), rightOnly.rows(), null, null, null, null, null, null);
        }

        if (judged) {
            WhereGuard.check(where);
        }
        String la = leftAlias == null || leftAlias.isBlank() ? lt : WhereGuard.alias(leftAlias);
        String ra = rightAlias == null || rightAlias.isBlank() ? rt : WhereGuard.alias(rightAlias);
        String on = " ON " + la + "." + lc + " = " + ra + "." + rc;
        // 판정 열 뒤에 정렬 기준 값(SQLP_K1…)을 붙여, 같은 기준으로 세운 순서표에서 순위를 찾는다.
        StringBuilder extra = new StringBuilder();
        if (judged) {
            extra.append(", ").append(keepColumn(where));
        }
        String values = computed ? valueColumns(select) : "";
        extra.append(values.isEmpty() ? "" : ", " + values);
        int valueCount = computed ? select.size() : 0;
        String keys = ordered ? keyColumns(orderBy) : "";
        extra.append(keys.isEmpty() ? "" : ", " + keys);
        int keyCount = ordered ? orderBy.size() : 0;
        Part leftOnly = part(run(engine, "SELECT " + la + ".*" + extra + " FROM " + leftHead + " " + la
                + " LEFT JOIN " + rt + " " + ra + on + " WHERE " + ra + "." + rc + " IS NULL", UNMATCHED),
                judged, valueCount, keyCount);
        Part rightOnly = part(run(engine, "SELECT " + ra + ".*" + extra + " FROM " + rightHead + " " + ra
                + " LEFT JOIN " + lt + " " + la + on + " WHERE " + la + "." + lc + " IS NULL", UNMATCHED),
                judged, valueCount, keyCount);
        int room = ROWS - leftOnly.rows.size();
        Part pairs = part(run(engine, "SELECT " + la + ".*, " + ra + ".*" + extra + " FROM " + leftHead + " " + la
                + " INNER JOIN " + rt + " " + ra + on, room), judged, valueCount, keyCount);

        Ranker ranker = null;
        if (ordered) {
            // 대표 행은 모두 이 두 묶음 안에 있다: 왼쪽 후보 LEFT JOIN 오른쪽 전체, 오른쪽 후보 중 짝 없는 행.
            String universe = "SELECT " + keys + " FROM " + leftHead + " " + la + " LEFT JOIN " + rt + " " + ra + on
                    + " UNION ALL SELECT " + keys + " FROM " + rightHead + " " + ra + " LEFT JOIN " + lt + " " + la + on
                    + " WHERE " + la + "." + lc + " IS NULL";
            QueryResult sorted = run(engine, "SELECT " + keyNames(orderBy.size(), "u.") + " FROM (" + universe + ") u ORDER BY "
                    + orderClause(orderBy, "u."), ORDER_UNIVERSE);
            ranker = new Ranker(sorted.rows());
        }
        int at = leftOnly.columns.size();
        List<Pair> matched = new ArrayList<>();
        for (int i = 0; i < pairs.rows.size(); i++) {
            List<Object> row = pairs.rows.get(i);
            matched.add(new Pair(row.subList(0, at), row.subList(at, row.size()), judged ? pairs.keep.get(i) : null,
                    ranker == null ? null : ranker.rank(pairs.keys.get(i)), computed ? pairs.values.get(i) : null));
        }
        return new JoinSample(new Side(left.name(), leftOnly.columns), new Side(right.name(), rightOnly.columns),
                matched, leftOnly.rows, rightOnly.rows,
                judged ? leftOnly.keep : null, judged ? rightOnly.keep : null,
                ranker == null ? null : ranker.ranks(leftOnly.keys), ranker == null ? null : ranker.ranks(rightOnly.keys),
                computed ? leftOnly.values : null, computed ? rightOnly.values : null);
    }

    /**
     * SELECT 식을 SQLP_V1… 열로 계산한다. 식마다 WHERE와 같은 검사를 거친다.
     * 끝의 -- 주석이 닫는 괄호를 삼키지 않게 줄을 바꾼다.
     */
    static String valueColumns(List<String> select) {
        List<String> cols = new ArrayList<>();
        for (int i = 0; i < select.size(); i++) {
            String e = select.get(i);
            if (e == null || e.isBlank()) {
                throw new SqlEngineException("SELECT 항목이 비어 있습니다");
            }
            WhereGuard.check(e);
            cols.add("(" + e + "\n) AS \"SQLP_V" + (i + 1) + "\"");
        }
        return String.join(", ", cols);
    }

    static String keepColumn(String where) {
        // 조건 끝에 -- 주석이 있어도 닫는 괄호가 주석이 되지 않도록 줄을 바꾼다.
        return "CASE WHEN (" + where + "\n) THEN 1 ELSE 0 END AS " + KEEP;
    }

    private record Part(List<String> columns, List<List<Object>> rows, List<Boolean> keep, List<List<Object>> values,
                        List<List<Object>> keys) {
    }

    /** 끝의 판정 열(있으면), SELECT 값 열 valueCount개, 정렬 기준 열 keyCount개를 차례로 떼어 낸다. */
    private static Part part(QueryResult r, boolean judged, int valueCount, int keyCount) {
        if (r.columns().isEmpty()) {
            return new Part(List.of(), List.of(), List.of(), List.of(), List.of());
        }
        int keepCols = judged ? 1 : 0;
        int userCols = r.columns().size() - keyCount - valueCount - keepCols;
        List<List<Object>> rows = new ArrayList<>();
        List<Boolean> keep = new ArrayList<>();
        List<List<Object>> values = new ArrayList<>();
        List<List<Object>> keys = new ArrayList<>();
        for (List<Object> row : r.rows()) {
            rows.add(row.subList(0, userCols));
            if (judged) {
                keep.add(row.get(userCols) instanceof Number n && n.intValue() == 1);
            }
            int v = userCols + keepCols;
            values.add(row.subList(v, v + valueCount));
            keys.add(row.subList(row.size() - keyCount, row.size()));
        }
        return new Part(r.columns().subList(0, userCols), rows, keep, values, keys);
    }

    /**
     * ORDER BY 절. 각 기준은 WHERE와 같은 검사를 거치고, 방향·NULL 순서는 정해진 단어만 받는다.
     * prefix가 있으면 기준 대신 SQLP_K1… 열을 쓴다(묶음 바깥에서 순서를 매길 때).
     */
    static String orderClause(List<OrderItem> items, String prefix) {
        List<String> parts = new ArrayList<>();
        for (int i = 0; i < items.size(); i++) {
            OrderItem item = items.get(i);
            String expr = prefix == null ? checkedExpr(item) + "\n" : prefix + keyName(i + 1);
            StringBuilder p = new StringBuilder(expr);
            String dir = item.dir() == null ? "" : item.dir().trim().toUpperCase(java.util.Locale.ROOT);
            if (!dir.isEmpty()) {
                if (!dir.equals("ASC") && !dir.equals("DESC")) {
                    throw new SqlEngineException("정렬 방향은 ASC나 DESC여야 합니다");
                }
                p.append(' ').append(dir);
            }
            String nulls = item.nulls() == null ? "" : item.nulls().trim().toUpperCase(java.util.Locale.ROOT);
            if (!nulls.isEmpty()) {
                if (!nulls.equals("FIRST") && !nulls.equals("LAST")) {
                    throw new SqlEngineException("NULLS 뒤에는 FIRST나 LAST여야 합니다");
                }
                p.append(" NULLS ").append(nulls);
            }
            parts.add(p.toString());
        }
        return String.join(", ", parts);
    }

    private static String checkedExpr(OrderItem item) {
        if (item == null || item.expr() == null || item.expr().isBlank()) {
            throw new SqlEngineException("정렬 기준이 비어 있습니다");
        }
        WhereGuard.check(item.expr());
        return item.expr();
    }

    private static String keyName(int i) {
        return "\"SQLP_K" + i + "\"";
    }

    private static String keyNames(int n, String prefix) {
        List<String> names = new ArrayList<>();
        for (int i = 1; i <= n; i++) {
            names.add(prefix + keyName(i));
        }
        return String.join(", ", names);
    }

    /** 정렬 기준 값을 SQLP_K1… 열로 꺼낸다. 방향 등도 여기서 미리 검사한다. */
    private static String keyColumns(List<OrderItem> items) {
        orderClause(items, null);
        List<String> cols = new ArrayList<>();
        for (int i = 0; i < items.size(); i++) {
            cols.add("(" + items.get(i).expr() + "\n) AS " + keyName(i + 1));
        }
        return String.join(", ", cols);
    }

    /** DB가 정렬한 기준 값 목록에서 순위를 찾는다. 같은 값은 같은 순위. 못 찾으면 null. */
    private static final class Ranker {
        private final java.util.Map<List<Object>, Integer> ranks = new java.util.HashMap<>();

        Ranker(List<List<Object>> sorted) {
            List<Object> prev = null;
            int rank = -1;
            for (List<Object> row : sorted) {
                List<Object> key = normalize(row);
                if (!key.equals(prev)) {
                    rank++;
                    prev = key;
                }
                ranks.putIfAbsent(key, rank);
            }
        }

        Integer rank(List<Object> key) {
            return ranks.get(normalize(key));
        }

        List<Integer> ranks(List<List<Object>> keys) {
            List<Integer> out = new ArrayList<>();
            for (List<Object> k : keys) {
                out.add(rank(k));
            }
            return out;
        }

        /** UNION으로 묶이면 숫자 형식(Integer/Long/BigDecimal)이 바뀔 수 있어 값으로만 비교한다. */
        private static List<Object> normalize(List<Object> row) {
            List<Object> out = new ArrayList<>(row.size());
            for (Object v : row) {
                out.add(v instanceof Number n ? new java.math.BigDecimal(n.toString()).stripTrailingZeros() : v);
            }
            return out;
        }
    }

    private static QueryResult run(SqlEngine engine, String sql, int maxRows) {
        if (maxRows <= 0) {
            return new QueryResult(List.of(), List.of(), false, null, 0);
        }
        return engine.execute(sql, maxRows, TIMEOUT_SECONDS);
    }

    static TableInfo findTable(List<TableInfo> tables, String name) {
        if (name == null || name.isBlank()) {
            throw new SqlEngineException("테이블 이름이 없습니다");
        }
        return tables.stream().filter(t -> t.name().equals(name)).findFirst()
                .or(() -> tables.stream().filter(t -> t.name().equalsIgnoreCase(name)).findFirst())
                .orElseThrow(() -> new SqlEngineException(name + " 테이블이 없습니다"));
    }

    static String findColumn(TableInfo table, String name) {
        if (name == null || name.isBlank()) {
            throw new SqlEngineException(table.name() + "의 컬럼 이름이 없습니다");
        }
        return table.columns().stream().map(TableInfo.Column::name).filter(c -> c.equals(name)).findFirst()
                .or(() -> table.columns().stream().map(TableInfo.Column::name).filter(c -> c.equalsIgnoreCase(name))
                        .findFirst())
                .orElseThrow(() -> new SqlEngineException(table.name() + "에 " + name + " 컬럼이 없습니다"));
    }
}
