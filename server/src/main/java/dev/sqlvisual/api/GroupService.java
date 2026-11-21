package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.JdbcEngine;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * GROUP BY를 보여 줄 재료. 그룹 값(COUNT, SUM 등)은 대표 행이 아니라 전체 데이터로 DB가 계산한다.
 * 그래서 화면의 그룹 결과는 실제 실행 결과의 그룹과 같다.
 * 그룹은 ORDER BY가 있으면 그 순서로, 없으면 행이 많은 그룹부터 GROUPS개.
 * 그룹마다 그 그룹에 속한 대표 행을 MEMBERS개까지 고른다.
 */
@Service
public class GroupService {

    static final int GROUPS = 4;
    static final int MEMBERS = 3;
    /** 대표 행을 찾으려고 읽어 보는 행의 최대 수 */
    static final int MEMBER_CANDIDATES = 2000;

    private static final Set<String> KINDS = Set.of("INNER", "LEFT", "RIGHT", "FULL");

    public record GroupRequest(String left, String right, String leftColumn, String rightColumn, String joinKind,
                               String leftAlias, String rightAlias, String where, List<String> groupBy,
                               List<String> aggregates, String having, List<SampleService.OrderItem> orderBy) {
    }

    /** keep: HAVING이 있을 때 그룹이 남는지. members: 그 그룹의 대표 행(왼쪽 열 다음 오른쪽 열). */
    public record Group(List<Object> keys, List<Object> values, long size, Boolean keep, List<List<Object>> members) {
    }

    public record GroupSample(SampleService.Side left, SampleService.Side right, List<String> keys,
                              List<String> aggregates, int totalGroups, List<Group> groups) {
    }

    private final EngineManager manager;

    public GroupService(EngineManager manager) {
        this.manager = manager;
    }

    public GroupSample group(GroupRequest req) {
        List<String> keys = req.groupBy() == null ? List.of() : req.groupBy();
        List<String> aggregates = req.aggregates() == null ? List.of() : req.aggregates();
        if (keys.isEmpty() && aggregates.isEmpty()) {
            throw new SqlEngineException("GROUP BY 기준이나 집계 함수가 필요합니다");
        }
        for (String k : keys) {
            checked(k, "GROUP BY 기준이 비어 있습니다");
        }
        for (String a : aggregates) {
            checked(a, "집계 식이 비어 있습니다");
        }
        boolean judged = req.where() != null && !req.where().isBlank();
        boolean having = req.having() != null && !req.having().isBlank();
        if (judged) {
            WhereGuard.check(req.where());
        }
        if (having) {
            WhereGuard.check(req.having());
        }
        boolean ordered = req.orderBy() != null && !req.orderBy().isEmpty();
        String order = ordered ? SampleService.orderClause(req.orderBy(), null) : null;

        SqlEngine engine = manager.current();
        List<TableInfo> tables = engine.listTables();
        TableInfo left = SampleService.findTable(tables, req.left());
        String lt = JdbcEngine.quote(left.name());
        String la = alias(req.leftAlias(), lt);
        String from;
        String select;
        TableInfo right = null;
        if (req.right() == null || req.right().isBlank()) {
            from = lt + " " + la;
            select = la + ".*";
        } else {
            right = SampleService.findTable(tables, req.right());
            String kind = req.joinKind() == null ? "INNER" : req.joinKind().trim().toUpperCase(Locale.ROOT);
            if (!KINDS.contains(kind)) {
                throw new SqlEngineException("조인 종류는 INNER, LEFT, RIGHT, FULL 중 하나여야 합니다");
            }
            String rt = JdbcEngine.quote(right.name());
            String ra = alias(req.rightAlias(), rt);
            String lc = JdbcEngine.quote(SampleService.findColumn(left, req.leftColumn()));
            String rc = JdbcEngine.quote(SampleService.findColumn(right, req.rightColumn()));
            from = lt + " " + la + " " + (kind.equals("INNER") ? "INNER" : kind + " OUTER") + " JOIN " + rt + " " + ra
                    + " ON " + la + "." + lc + " = " + ra + "." + rc;
            select = la + ".*, " + ra + ".*";
        }
        String where = judged ? " WHERE (" + req.where() + "\n)" : "";

        // 1) 그룹: 기준 값, 집계 값, 행 수, HAVING 판정, 전체 그룹 수
        List<String> cols = new ArrayList<>();
        for (int i = 0; i < keys.size(); i++) {
            cols.add(expr(keys.get(i)) + " AS \"SQLP_K" + (i + 1) + "\"");
        }
        for (int i = 0; i < aggregates.size(); i++) {
            cols.add(expr(aggregates.get(i)) + " AS \"SQLP_A" + (i + 1) + "\"");
        }
        cols.add("COUNT(*) AS \"SQLP_SIZE\"");
        if (having) {
            cols.add("CASE WHEN (" + req.having() + "\n) THEN 1 ELSE 0 END AS \"SQLP_KEEP\"");
        }
        cols.add("COUNT(*) OVER () AS \"SQLP_TOTAL\"");
        StringBuilder groupSql = new StringBuilder("SELECT " + String.join(", ", cols) + " FROM " + from + where);
        if (!keys.isEmpty()) {
            groupSql.append(" GROUP BY ").append(String.join(", ", keys.stream().map(GroupService::expr).toList()));
            groupSql.append(" ORDER BY ").append(ordered ? order
                    : "COUNT(*) DESC, " + String.join(", ", keys.stream().map(GroupService::expr).toList()));
        }
        QueryResult g = engine.execute(groupSql.toString(), GROUPS, SampleService.TIMEOUT_SECONDS);

        // 2) 대표 행: 기준 값을 함께 읽어 그룹마다 MEMBERS개까지 고른다.
        StringBuilder memberSql = new StringBuilder("SELECT " + select);
        for (int i = 0; i < keys.size(); i++) {
            memberSql.append(", ").append(expr(keys.get(i))).append(" AS \"SQLP_K").append(i + 1).append('"');
        }
        memberSql.append(" FROM ").append(from).append(where);
        QueryResult m = engine.execute(memberSql.toString(), keys.isEmpty() ? MEMBERS : MEMBER_CANDIDATES,
                SampleService.TIMEOUT_SECONDS);
        int userCols = m.columns().size() - keys.size();
        Map<List<Object>, List<List<Object>>> byKey = new HashMap<>();
        for (List<Object> row : m.rows()) {
            List<List<Object>> bucket = byKey.computeIfAbsent(normalize(row.subList(userCols, row.size())), k -> new ArrayList<>());
            if (bucket.size() < MEMBERS) {
                bucket.add(row.subList(0, userCols));
            }
        }

        int k = keys.size();
        int a = aggregates.size();
        List<Group> groups = new ArrayList<>();
        int total = 0;
        for (List<Object> row : g.rows()) {
            List<Object> keyValues = row.subList(0, k);
            List<List<Object>> members = byKey.getOrDefault(normalize(keyValues), List.of());
            Boolean keep = having ? ((Number) row.get(k + a + 1)).intValue() == 1 : null;
            groups.add(new Group(keyValues, row.subList(k, k + a), ((Number) row.get(k + a)).longValue(), keep, members));
            total = ((Number) row.get(row.size() - 1)).intValue();
        }
        int leftCount = left.columns().size();
        List<String> memberCols = m.columns().subList(0, userCols);
        SampleService.Side leftSide = new SampleService.Side(left.name(), memberCols.subList(0, Math.min(leftCount, memberCols.size())));
        SampleService.Side rightSide = right == null ? null
                : new SampleService.Side(right.name(), memberCols.subList(Math.min(leftCount, memberCols.size()), memberCols.size()));
        return new GroupSample(leftSide, rightSide, keys, aggregates, total, groups);
    }

    private static String alias(String alias, String quotedTable) {
        return alias == null || alias.isBlank() ? quotedTable : WhereGuard.alias(alias);
    }

    private static void checked(String expr, String emptyMessage) {
        if (expr == null || expr.isBlank()) {
            throw new SqlEngineException(emptyMessage);
        }
        WhereGuard.check(expr);
    }

    /** 끝의 -- 주석이 닫는 괄호를 삼키지 않게 줄을 바꾼다. */
    private static String expr(String e) {
        return "(" + e + "\n)";
    }

    /** 숫자는 형식(Integer/Long/BigDecimal)이 달라도 값으로 비교한다. */
    private static List<Object> normalize(List<Object> values) {
        List<Object> out = new ArrayList<>(values.size());
        for (Object v : values) {
            out.add(v instanceof Number n ? new BigDecimal(n.toString()).stripTrailingZeros() : v);
        }
        return out;
    }
}
