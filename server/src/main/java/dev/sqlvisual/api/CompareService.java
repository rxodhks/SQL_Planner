package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

/**
 * 결과 비교. 두 조회 문장의 결과를 DB가 전체 행으로 비교한다(화면에 보인 앞쪽 행만이 아니라).
 * 행의 순서는 보지 않고, 같은 행이 몇 번 있는지까지 센다. 컬럼은 이름이 아니라 순서로 맞춘다(UNION처럼).
 * NULL은 NULL과 같은 값으로 본다(GROUP BY처럼).
 */
@Service
public class CompareService {

    /** 다른 행을 몇 개까지 보여 줄지. 개수는 이와 상관없이 정확히 센다 */
    static final int ROWS = 500;
    static final int TIMEOUT_SECONDS = SqlEngine.EXPLAIN_TIMEOUT_SECONDS;

    private static final Pattern FIRST_WORD = Pattern.compile("^\\s*\\(*\\s*([\\p{L}]+)");

    public record Request(String base, String other) {
    }

    /** values: 행의 값, base·other: 그 행이 기준·비교 결과에 몇 번 있는지 */
    public record Diff(List<Object> values, long base, long other) {
    }

    /**
     * same: 두 결과에 함께 있는 행 수(같은 행이 기준에 2번, 비교에 1번이면 1). differentGroups: 개수가 다른 서로 다른 행의 수.
     * rows: 개수가 다른 행(앞쪽 ROWS개). otherColumns: 비교 결과의 컬럼 이름(순서로 맞추므로 기준과 다를 수 있다).
     */
    public record Comparison(List<String> columns, List<String> otherColumns, long baseRows, long otherRows, long same,
                             long differentGroups, List<Diff> rows, boolean truncated, long elapsedMs) {
    }

    private final EngineManager manager;

    public CompareService(EngineManager manager) {
        this.manager = manager;
    }

    public Comparison compare(Request req) {
        return compare(manager.current(), req);
    }

    Comparison compare(SqlEngine engine, Request req) {
        String base = query(req == null ? null : req.base());
        String other = query(req == null ? null : req.other());
        long started = System.nanoTime();
        // 컬럼은 문장을 그대로 실행해 알아낸다(감싸면 같은 이름이 두 번 있는 결과를 DB가 거절한다)
        List<String> columns = engine.execute(base, 0, TIMEOUT_SECONDS).columns();
        List<String> otherColumns = engine.execute(other, 0, TIMEOUT_SECONDS).columns();
        if (columns.size() != otherColumns.size()) {
            throw new SqlEngineException("열 개수가 다릅니다(기준 " + columns.size() + "개, 비교 " + otherColumns.size() + "개). 비교하려면 컬럼 수가 같아야 합니다");
        }
        // WITH의 컬럼 이름 목록으로 위치마다 새 이름(C1…)을 붙여, 이름이 겹치거나 달라도 순서로 맞춘다
        String names = IntStream.rangeClosed(1, columns.size()).mapToObj(i -> "C" + i).collect(Collectors.joining(", "));
        String with = "WITH sqlp_b (" + names + ") AS (" + base + "), sqlp_o (" + names + ") AS (" + other + "), "
                + "sqlp_d AS (SELECT " + names + ", SUM(sqlp_x) AS sqlp_nb, SUM(sqlp_y) AS sqlp_no FROM ("
                + "SELECT " + names + ", 1 AS sqlp_x, 0 AS sqlp_y FROM sqlp_b UNION ALL SELECT " + names + ", 0, 1 FROM sqlp_o) sqlp_u "
                + "GROUP BY " + names + ") ";
        List<Object> totals = engine.execute(with + "SELECT SUM(sqlp_nb), SUM(sqlp_no), SUM(LEAST(sqlp_nb, sqlp_no)), "
                + "SUM(CASE WHEN sqlp_nb <> sqlp_no THEN 1 ELSE 0 END) FROM sqlp_d", 1, TIMEOUT_SECONDS).rows().get(0);
        QueryResult diff = engine.execute(with + "SELECT " + names + ", sqlp_nb, sqlp_no FROM sqlp_d WHERE sqlp_nb <> sqlp_no ORDER BY "
                + names + " FETCH FIRST " + ROWS + " ROWS ONLY", ROWS, TIMEOUT_SECONDS);
        long elapsed = (System.nanoTime() - started) / 1_000_000;
        int n = columns.size();
        List<Diff> rows = new ArrayList<>();
        for (List<Object> r : diff.rows()) {
            rows.add(new Diff(new ArrayList<>(r.subList(0, n)), number(r.get(n)), number(r.get(n + 1))));
        }
        long differentGroups = number(totals.get(3));
        return new Comparison(columns, otherColumns, number(totals.get(0)), number(totals.get(1)), number(totals.get(2)),
                differentGroups, rows, differentGroups > rows.size(), elapsed);
    }

    /** 조회 문장(SELECT·WITH) 하나만, 데이터를 바꿀 수 없는 것만 받는다. 끝의 ;는 뗀다 */
    static String query(String sql) {
        String s = sql == null ? "" : sql.strip();
        while (s.endsWith(";")) {
            s = s.substring(0, s.length() - 1).strip();
        }
        Matcher m = FIRST_WORD.matcher(WhereGuard.codeOnly(s));
        String first = m.find() ? m.group(1).toUpperCase(Locale.ROOT) : "";
        if (!first.equals("SELECT") && !first.equals("WITH")) {
            throw refuse();
        }
        try {
            WhereGuard.check(s);
        } catch (SqlEngineException e) {
            throw refuse();
        }
        return s;
    }

    private static SqlEngineException refuse() {
        return new SqlEngineException("비교는 조회 문장(SELECT·WITH) 하나만 할 수 있습니다. 데이터를 바꾸는 문장이나 여러 문장은 비교하지 않습니다");
    }

    private static long number(Object v) {
        if (v instanceof Number num) {
            return num.longValue();
        }
        return v == null ? 0 : Long.parseLong(v.toString());
    }
}
