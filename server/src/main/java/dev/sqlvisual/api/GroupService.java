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
                               List<List<Integer>> groupingSets, List<String> windows, List<String> distinctOn,
                               GroupLimit limit) {
    }

    /** 그룹으로 접은 뒤의 행 개수 제한(FETCH·LIMIT·OFFSET). count가 null이면 OFFSET만. */
    public record GroupLimit(Integer count, Integer offset, Boolean percent, Boolean ties) {
    }

    /**
     * keep: HAVING이 있을 때 그룹이 남는지. members: 그 그룹의 대표 행(왼쪽 열 다음 오른쪽 열).
     * rolled: ROLLUP·CUBE·GROUPING SETS일 때 기준마다 묶지 않은(소계로 합친) 것인지. 보통 GROUP BY는 null.
     */
    /**
     * windowValues: 그룹으로 접은 행에서 계산한 분석 함수 값, duplicate: DISTINCT로 앞 그룹과 결과가 같아 빠지는지,
     * cut: 행 개수 제한으로 잘리는지(DISTINCT로 빠진 그룹은 세지 않는다).
     */
    public record Group(List<Object> keys, List<Object> values, long size, Boolean keep, List<List<Object>> members,
                        List<Boolean> rolled, List<Object> windowValues, Boolean duplicate, Boolean cut) {
        Group(List<Object> keys, List<Object> values, long size, Boolean keep, List<List<Object>> members) {
            this(keys, values, size, keep, members, null, null, null, null);
        }

        Group(List<Object> keys, List<Object> values, long size, Boolean keep, List<List<Object>> members, List<Boolean> rolled) {
            this(keys, values, size, keep, members, rolled, null, null, null);
        }
    }

    /**
     * survivors: HAVING·DISTINCT를 거친 그룹 수, finalGroups: 행 개수 제한까지 거친 최종 행 수(WITH TIES는 null).
     * HAVING·DISTINCT·제한이 없으면 둘 다 null.
     */
    public record GroupSample(SampleService.Side left, SampleService.Side right, List<String> keys,
                              List<String> aggregates, int totalGroups, List<Group> groups, Long survivors, Long finalGroups) {
        GroupSample(SampleService.Side left, SampleService.Side right, List<String> keys, List<String> aggregates,
                    int totalGroups, List<Group> groups) {
            this(left, right, keys, aggregates, totalGroups, groups, null, null);
        }
    }

    private final EngineManager manager;

    public GroupService(EngineManager manager) {
        this.manager = manager;
    }

    public GroupSample group(GroupRequest req) {
        List<String> keys = req.groupBy() == null ? List.of() : req.groupBy();
        List<String> aggregates = req.aggregates() == null ? List.of() : req.aggregates();
        if (keys.isEmpty() && aggregates.isEmpty() && (req.having() == null || req.having().isBlank())) {
            throw new SqlEngineException("GROUP BY 기준이나 집계 함수가 필요합니다");
        }
        List<String> windows = req.windows() == null ? List.of() : req.windows();
        List<String> distinctOn = req.distinctOn() == null ? List.of() : req.distinctOn();
        for (String w : windows) {
            checked(w, "분석 함수가 비어 있습니다");
        }
        for (String d : distinctOn) {
            checked(d, "DISTINCT 항목이 비어 있습니다");
        }
        GroupLimit limit = req.limit();
        if (limit != null) {
            if ((limit.count() != null && limit.count() < 0) || (limit.offset() != null && limit.offset() < 0)) {
                throw new SqlEngineException("행 개수는 0 이상이어야 합니다");
            }
            if (Boolean.TRUE.equals(limit.percent()) && limit.count() != null && limit.count() > 100) {
                throw new SqlEngineException("PERCENT는 0에서 100 사이여야 합니다");
            }
        }
        for (String k : keys) {
            checked(k, "GROUP BY 기준이 비어 있습니다");
        }
        for (String a : aggregates) {
            checked(a, "집계 식이 비어 있습니다");
        }
        // SELECT DISTINCT에 분석 함수가 있으면: 분석 함수는 행마다 먼저 계산하고, 그 결과가 같은 행을 합친다.
        // GROUP BY에는 분석 함수를 쓸 수 없으므로, 행마다 계산한 표를 만든 뒤 그 열로 모은다.
        boolean windowKeys = keys.stream().anyMatch(GroupService::hasWindow);
        if (windowKeys && (!aggregates.isEmpty() || !windows.isEmpty() || !distinctOn.isEmpty()
                || (req.having() != null && !req.having().isBlank())
                || (req.groupingSets() != null && !req.groupingSets().isEmpty()))) {
            throw new SqlEngineException("분석 함수는 GROUP BY 기준으로 쓸 수 없습니다");
        }
        boolean judged = req.where() != null && !req.where().isBlank();
        boolean having = req.having() != null && !req.having().isBlank();
        if (judged) {
            WhereGuard.check(req.where());
        }
        if (having) {
            WhereGuard.check(req.having());
        }
        // GROUP BY 기준이 없으면(집계만) 결과가 한 행이라 ORDER BY는 아무것도 바꾸지 않는다. DB도 받아들이므로 무시한다.
        boolean ordered = !keys.isEmpty() && req.orderBy() != null && !req.orderBy().isEmpty();
        if (ordered) {
            // 방향·NULLS를 검사하고 식마다 WHERE와 같은 검사를 거친다
            SampleService.orderClause(req.orderBy(), null);
        }
        // 정렬 기준 식: 그룹마다 안쪽에서 열(SQLP_Kn)로 계산한다
        List<String> orderExprs = new ArrayList<>();
        if (ordered) {
            for (SampleService.OrderItem item : req.orderBy()) {
                orderExprs.add(expr(item.expr()));
            }
        }
        List<String> groupByRefs;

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
        List<String> keyRefs = new ArrayList<>();
        String rowsFrom = " FROM " + from + where;
        if (windowKeys) {
            // 행마다 계산한 표: 기준은 SQLP_G1.., 정렬 기준은 SQLP_K1..(orderClause가 쓰는 이름)
            List<String> inner = new ArrayList<>();
            for (int i = 0; i < keys.size(); i++) {
                inner.add(expr(keys.get(i)) + " AS \"SQLP_G" + (i + 1) + "\"");
                keyRefs.add("\"SQLP_D\".\"SQLP_G" + (i + 1) + "\"");
            }
            List<String> orderRefs = new ArrayList<>();
            if (ordered) {
                for (int i = 0; i < req.orderBy().size(); i++) {
                    inner.add(expr(req.orderBy().get(i).expr()) + " AS \"SQLP_K" + (i + 1) + "\"");
                    orderRefs.add("\"SQLP_D\".\"SQLP_K" + (i + 1) + "\"");
                }
            }
            rowsFrom = " FROM (SELECT " + String.join(", ", inner) + rowsFrom + ") \"SQLP_D\"";
            // DISTINCT의 ORDER BY는 SELECT 항목으로 정해지므로 함께 모아도 묶음이 늘지 않는다.
            groupByRefs = new ArrayList<>(keyRefs);
            groupByRefs.addAll(orderRefs);
            orderExprs = orderRefs;
        } else {
            for (String k : keys) {
                keyRefs.add(expr(k));
            }
            groupByRefs = keyRefs;
        }
        // 그룹마다 사용자 식(기준·집계·HAVING·분석 함수·DISTINCT 항목·정렬 기준)을 먼저 열로 계산하고(안쪽),
        // 그 열로 순서·중복·순위를 매긴다(바깥). 사용자 식에 분석 함수가 있어도 분석 함수 안에 분석 함수가 들어가지 않는다.
        String gr = "\"SQLP_GR\".";
        List<String> inner = new ArrayList<>();
        for (int i = 0; i < keys.size(); i++) {
            inner.add(keyRefs.get(i) + " AS \"SQLP_G" + (i + 1) + "\"");
        }
        for (int i = 0; i < aggregates.size(); i++) {
            inner.add(expr(aggregates.get(i)) + " AS \"SQLP_A" + (i + 1) + "\"");
        }
        // 오라클은 안쪽에 같은 COUNT(*)가 둘 있고 바깥에 COUNT(*) OVER ()가 있으면 값을 NULL이나 엉뚱한 수로 돌려준다
        // (집계 식에 COUNT(*)를 쓴 사용자 문장과 함께 확인함). 그룹의 행 수는 다른 식(SUM(1))으로 센다.
        inner.add("COALESCE(SUM(1), 0) AS \"SQLP_SIZE\"");
        inner.add((having ? "CASE WHEN (" + req.having() + "\n) THEN 1 ELSE 0 END" : "1") + " AS \"SQLP_KEEP\"");
        for (int i = 0; i < windows.size(); i++) {
            inner.add(expr(windows.get(i)) + " AS \"SQLP_W" + (i + 1) + "\"");
        }
        for (int i = 0; i < distinctOn.size(); i++) {
            inner.add(expr(distinctOn.get(i)) + " AS \"SQLP_D" + (i + 1) + "\"");
        }
        for (int i = 0; i < orderExprs.size(); i++) {
            inner.add(orderExprs.get(i) + " AS \"SQLP_K" + (i + 1) + "\"");
        }
        String groupBy = keys.isEmpty() ? "" : " GROUP BY " + String.join(", ", groupByRefs);
        String body = rowsFrom + groupBy;
        String groupsFrom = " FROM (SELECT " + String.join(", ", inner) + body + ") \"SQLP_GR\"";

        String keepCol = gr + "\"SQLP_KEEP\"";
        List<String> keyCols = new ArrayList<>();
        for (int i = 0; i < keys.size(); i++) {
            keyCols.add(gr + "\"SQLP_G" + (i + 1) + "\"");
        }
        String groupOrder = keys.isEmpty() ? gr + "\"SQLP_SIZE\""
                : ordered ? SampleService.orderClause(req.orderBy(), gr)
                : gr + "\"SQLP_SIZE\" DESC, " + String.join(", ", keyCols);
        boolean distinct = !distinctOn.isEmpty();
        // 결과(SELECT 항목)가 같은 그룹 중 정렬 순서로 첫 그룹만 남는다. HAVING으로 빠진 그룹끼리는 따로 센다.
        List<String> distinctCols = new ArrayList<>();
        for (int i = 0; i < distinctOn.size(); i++) {
            distinctCols.add(gr + "\"SQLP_D" + (i + 1) + "\"");
        }
        String dn = distinct ? "ROW_NUMBER() OVER (PARTITION BY " + keepCol + ", " + String.join(", ", distinctCols)
                + " ORDER BY " + groupOrder + ") AS \"SQLP_DN\"" : null;
        boolean ties = limit != null && Boolean.TRUE.equals(limit.ties());

        // 1) 그룹: 기준 값, 집계 값, 행 수, HAVING 판정, 전체 그룹 수, 분석 함수 값, 중복 순번, 순위
        List<String> cols = new ArrayList<>(keyCols);
        for (int i = 0; i < aggregates.size(); i++) {
            cols.add(gr + "\"SQLP_A" + (i + 1) + "\"");
        }
        cols.add(gr + "\"SQLP_SIZE\"");
        if (having) {
            cols.add(keepCol);
        }
        cols.add("SUM(1) OVER () AS \"SQLP_TOTAL\"");
        for (int i = 0; i < windows.size(); i++) {
            cols.add(gr + "\"SQLP_W" + (i + 1) + "\"");
        }
        if (distinct) {
            cols.add(dn);
        }
        if (ties) {
            cols.add("RANK() OVER (PARTITION BY " + keepCol + " ORDER BY " + groupOrder + ") AS \"SQLP_RANK\"");
        }
        StringBuilder groupSql = new StringBuilder("SELECT " + String.join(", ", cols) + groupsFrom);
        if (!keys.isEmpty()) {
            groupSql.append(" ORDER BY ").append(groupOrder);
        }
        QueryResult g = engine.execute(groupSql.toString(), GROUPS, SampleService.TIMEOUT_SECONDS);

        // HAVING·DISTINCT를 거친 그룹 수: 행 개수 제한과 PERCENT의 기준
        Long survivors = null;
        if (having || distinct || limit != null) {
            String counted = "SELECT " + keepCol + " AS \"SQLP_KEEP\"" + (distinct ? ", " + dn : "") + groupsFrom;
            QueryResult c = engine.execute("SELECT COUNT(*) FROM (" + counted + ") \"SQLP_G\" WHERE \"SQLP_KEEP\" = 1"
                    + (distinct ? " AND \"SQLP_DN\" = 1" : ""), 1, SampleService.TIMEOUT_SECONDS);
            survivors = ((Number) c.rows().get(0).get(0)).longValue();
        }
        int offset = limit == null || limit.offset() == null ? 0 : limit.offset();
        Long keepCount = null;
        if (limit != null && limit.count() != null) {
            keepCount = Boolean.TRUE.equals(limit.percent())
                    ? (long) Math.ceil(survivors * limit.count() / 100.0)
                    : limit.count().longValue();
        }
        Long finalGroups = survivors == null ? null
                : limit == null ? survivors
                : ties ? null
                : Math.max(0, Math.min(survivors - offset, keepCount == null ? Long.MAX_VALUE : keepCount));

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
        int totalAt = k + a + 1 + (having ? 1 : 0);
        int w = windows.size();
        List<Group> groups = new ArrayList<>();
        int total = 0;
        long position = 0;
        Object cutRank = null;
        for (List<Object> row : g.rows()) {
            List<Object> keyValues = row.subList(0, k);
            List<List<Object>> members = byKey.getOrDefault(normalize(keyValues), List.of());
            Boolean keep = having ? ((Number) row.get(k + a + 1)).intValue() == 1 : null;
            List<Object> windowValues = w > 0 ? row.subList(totalAt + 1, totalAt + 1 + w) : null;
            Boolean duplicate = distinct ? ((Number) row.get(totalAt + 1 + w)).intValue() > 1 : null;
            Boolean cut = null;
            if (limit != null && !Boolean.FALSE.equals(keep) && !Boolean.TRUE.equals(duplicate)) {
                // 정렬된 순서대로 살아남은 그룹을 세며 OFFSET 앞과 개수 뒤를 자른다. WITH TIES는 마지막 그룹과 순위가 같으면 남긴다.
                position++;
                Object rank = ties ? row.get(row.size() - 1) : null;
                boolean before = position <= offset;
                boolean within = keepCount == null || position <= offset + keepCount;
                if (ties && within && position == offset + keepCount) {
                    cutRank = rank;
                }
                boolean tied = ties && !within && cutRank != null && cutRank.equals(rank);
                cut = before || !(within || tied);
            }
            groups.add(new Group(keyValues, row.subList(k, k + a), ((Number) row.get(k + a)).longValue(), keep, members, null,
                    windowValues, duplicate, cut));
            total = ((Number) row.get(totalAt)).intValue();
        }
        SampleService.Side leftSide = new SampleService.Side(FromChain.names(leftParts), memberCols.subList(0, mid));
        SampleService.Side rightSide = joined
                ? new SampleService.Side(parts.get(parts.size() - 1).name(), memberCols.subList(mid + 1, memberCols.size()))
                : null;
        return new GroupSample(leftSide, rightSide, keys, aggregates, total, groups, survivors, finalGroups);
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

    private static final java.util.regex.Pattern OVER = java.util.regex.Pattern.compile("(?i)\\bOVER\\s*\\(");

    /** 분석 함수(… OVER (…))가 들어 있는 식인지. 문자열 속 글자는 보지 않는다. */
    static boolean hasWindow(String e) {
        return OVER.matcher(e.replaceAll("'(?:[^']|'')*'", "''")).find();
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
