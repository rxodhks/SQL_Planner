package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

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

    public record GroupRequest(String with, String left, String leftSubquery, List<FromChain.Item> prior, String right,
                               String rightSubquery, String on, Boolean cross,
                               String leftColumn, String rightColumn, String joinKind,
                               String leftAlias, String rightAlias, String where, List<String> groupBy,
                               List<String> aggregates, String having, List<SampleService.OrderItem> orderBy,
                               List<List<Integer>> groupingSets) {
    }

    /**
     * keep: HAVING이 있을 때 그룹이 남는지. members: 그 그룹의 대표 행(왼쪽 열 다음 오른쪽 열).
     * rolled: ROLLUP·CUBE·GROUPING SETS일 때 기준마다 묶지 않은(소계로 합친) 것인지. 보통 GROUP BY는 null.
     */
    public record Group(List<Object> keys, List<Object> values, long size, Boolean keep, List<List<Object>> members,
                        List<Boolean> rolled) {
        Group(List<Object> keys, List<Object> values, long size, Boolean keep, List<List<Object>> members) {
            this(keys, values, size, keep, members, null);
        }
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

        SqlEngine engine = WithPrefixEngine.of(manager.current(), req.with());
        List<TableInfo> tables = engine.listTables();
        List<FromChain.Part> parts = FromChain.whole(tables, req.left(), req.leftSubquery(), req.leftAlias(), req.prior(),
                req.right(), req.rightSubquery(), req.rightAlias(), req.joinKind(), req.on(), req.cross(),
                req.leftColumn(), req.rightColumn());
        String from = FromChain.from(engine, parts, 0);
        boolean joined = parts.size() > 1;
        // 대표 행: 왼쪽 열들, 나눔 표시 열, 마지막 항목의 열. 나눔 표시로 왼쪽·오른쪽 열을 가른다.
        List<FromChain.Part> leftParts = joined ? parts.subList(0, parts.size() - 1) : parts;
        String select = joined
                ? FromChain.all(leftParts) + ", 0 AS \"SQLP_MID\", " + parts.get(parts.size() - 1).alias() + ".*"
                : FromChain.all(parts);
        String where = judged ? " WHERE (" + req.where() + "\n)" : "";
        if (req.groupingSets() != null && !req.groupingSets().isEmpty()) {
            return groupingSets(engine, req, keys, aggregates, from, where, having, parts, leftParts, joined);
        }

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
        List<String> memberCols = m.columns().subList(0, userCols);
        int mid = joined ? memberCols.indexOf("SQLP_MID") : memberCols.size();
        if (mid < 0) {
            throw new SqlEngineException("대표 행의 열을 나누지 못했습니다");
        }
        Map<List<Object>, List<List<Object>>> byKey = new HashMap<>();
        for (List<Object> row : m.rows()) {
            List<List<Object>> bucket = byKey.computeIfAbsent(normalize(row.subList(userCols, row.size())), k -> new ArrayList<>());
            if (bucket.size() < MEMBERS) {
                List<Object> cells = new ArrayList<>(row.subList(0, mid));
                if (joined) {
                    cells.addAll(row.subList(mid + 1, userCols));
                }
                bucket.add(cells);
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
        SampleService.Side leftSide = new SampleService.Side(FromChain.names(leftParts), memberCols.subList(0, mid));
        SampleService.Side rightSide = joined
                ? new SampleService.Side(parts.get(parts.size() - 1).name(), memberCols.subList(mid + 1, memberCols.size()))
                : null;
        return new GroupSample(leftSide, rightSide, keys, aggregates, total, groups);
    }

    /** 화면에 보여 줄 ROLLUP·CUBE·GROUPING SETS의 행 수 */
    static final int SET_ROWS = 12;

    /**
     * ROLLUP·CUBE·GROUPING SETS. 정의대로 묶음(grouping set)마다 GROUP BY한 결과를 UNION ALL로 잇는다.
     * 각 묶음의 집계는 DB가 전체 데이터로 계산한다. 묶지 않은 기준은 NULL이고, rolled에 표시한다.
     * (기본 엔진 H2는 ROLLUP 문법이 없어 이렇게 풀어 쓴다. 결과는 같다.)
     * 순서: 앞 기준부터, 같은 값 안에서는 상세 행 다음에 소계, 맨 끝에 총계.
     */
    private GroupSample groupingSets(SqlEngine engine, GroupRequest req, List<String> keys, List<String> aggregates,
                                     String from, String where, boolean having, List<FromChain.Part> parts,
                                     List<FromChain.Part> leftParts, boolean joined) {
        List<String> branches = new ArrayList<>();
        for (List<Integer> set : req.groupingSets()) {
            for (Integer i : set) {
                if (i == null || i < 0 || i >= keys.size()) {
                    throw new SqlEngineException("묶음의 기준 번호가 맞지 않습니다");
                }
            }
            List<String> cols = new ArrayList<>();
            for (int i = 0; i < keys.size(); i++) {
                cols.add((set.contains(i) ? expr(keys.get(i)) : "NULL") + " AS \"SQLP_K" + (i + 1) + "\"");
            }
            for (int i = 0; i < aggregates.size(); i++) {
                cols.add(expr(aggregates.get(i)) + " AS \"SQLP_A" + (i + 1) + "\"");
            }
            cols.add("COUNT(*) AS \"SQLP_SIZE\"");
            if (having) {
                cols.add("CASE WHEN (" + req.having() + "\n) THEN 1 ELSE 0 END AS \"SQLP_KEEP\"");
            }
            for (int i = 0; i < keys.size(); i++) {
                cols.add((set.contains(i) ? "0" : "1") + " AS \"SQLP_G" + (i + 1) + "\"");
            }
            StringBuilder b = new StringBuilder("SELECT " + String.join(", ", cols) + " FROM " + from + where);
            if (!set.isEmpty()) {
                b.append(" GROUP BY ").append(String.join(", ", set.stream().map(i -> expr(keys.get(i))).toList()));
            }
            branches.add(b.toString());
        }
        List<String> sort = new ArrayList<>();
        for (int i = 0; i < keys.size(); i++) {
            sort.add("\"SQLP_U\".\"SQLP_G" + (i + 1) + "\"");
            sort.add("\"SQLP_U\".\"SQLP_K" + (i + 1) + "\"");
        }
        String union = "(" + String.join("\nUNION ALL\n", branches) + ") \"SQLP_U\"";
        QueryResult r = engine.execute("SELECT \"SQLP_U\".* FROM " + union + " ORDER BY " + String.join(", ", sort), SET_ROWS,
                SampleService.TIMEOUT_SECONDS);
        long total = ((Number) engine.execute("SELECT COUNT(*) FROM " + union, 1, SampleService.TIMEOUT_SECONDS)
                .rows().get(0).get(0)).longValue();
        int k = keys.size();
        int a = aggregates.size();
        int flagsAt = k + a + 1 + (having ? 1 : 0);
        List<Group> groups = new ArrayList<>();
        for (List<Object> row : r.rows()) {
            List<Boolean> rolled = new ArrayList<>();
            for (int i = 0; i < k; i++) {
                rolled.add(((Number) row.get(flagsAt + i)).intValue() == 1);
            }
            Boolean keep = having ? ((Number) row.get(k + a + 1)).intValue() == 1 : null;
            groups.add(new Group(row.subList(0, k), row.subList(k, k + a), ((Number) row.get(k + a)).longValue(), keep,
                    List.of(), rolled));
        }
        // 대표 행은 보여 주지 않으므로 열 이름만 알면 된다.
        String select = joined
                ? FromChain.all(leftParts) + ", 0 AS \"SQLP_MID\", " + parts.get(parts.size() - 1).alias() + ".*"
                : FromChain.all(parts);
        List<String> memberCols = engine.execute("SELECT " + select + " FROM " + from + where, 1, SampleService.TIMEOUT_SECONDS)
                .columns();
        int mid = joined ? memberCols.indexOf("SQLP_MID") : memberCols.size();
        SampleService.Side leftSide = new SampleService.Side(FromChain.names(leftParts), memberCols.subList(0, mid));
        SampleService.Side rightSide = joined
                ? new SampleService.Side(parts.get(parts.size() - 1).name(), memberCols.subList(mid + 1, memberCols.size()))
                : null;
        return new GroupSample(leftSide, rightSide, keys, aggregates, (int) total, groups);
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
