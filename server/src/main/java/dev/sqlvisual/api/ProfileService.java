package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.JdbcEngine;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import dev.sqlvisual.engine.SqlTimeoutException;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * 테이블 프로필. 컬럼마다 NULL 수·서로 다른 값 수·최솟값·최댓값·(숫자면) 평균을 DB가 전체 데이터로 정확히 센다.
 * 표본으로 어림하지 않는다. 테이블은 한 번만 읽도록 모든 컬럼의 집계를 한 문장에 묶는다.
 * DB가 어떤 컬럼의 집계를 거절하면(예: 오라클 CLOB의 DISTINCT) 그 컬럼만 따로 다시 묻고, 거절 이유를 그대로 담는다.
 */
@Service
public class ProfileService {

    /** 정확도가 먼저라 넉넉히 기다린다. 넘으면 숫자를 어림하지 않고 오류로 알린다 */
    static final int TIMEOUT_SECONDS = SqlEngine.EXPLAIN_TIMEOUT_SECONDS;
    /** 자주 나오는 값을 몇 개까지 보여 줄지 */
    static final int TOP = 5;

    private static final Pattern NUMERIC = Pattern.compile(
            "^(NUMBER|NUMERIC|DECIMAL|DEC|DECFLOAT|INT|INTEGER|BIGINT|SMALLINT|TINYINT|HUGEINT|UHUGEINT|UBIGINT|UINTEGER"
                    + "|USMALLINT|UTINYINT|INT2|INT4|INT8|DOUBLE|FLOAT|FLOAT4|FLOAT8|REAL|BINARY_FLOAT|BINARY_DOUBLE)"
                    // 뒤에 올 수 있는 것은 자릿수·PRECISION뿐(INTEGER ARRAY 같은 것은 숫자가 아니다)
                    + "(\\s*\\([^)]*\\)|\\s+PRECISION)?$");

    private static final Pattern TEXT = Pattern.compile(
            "^(VARCHAR2|NVARCHAR2|VARCHAR|NVARCHAR|CHARACTER VARYING|NATIONAL CHARACTER VARYING|VARCHAR_IGNORECASE|TEXT|STRING)"
                    + "(\\s*\\([^)]*\\))?$");

    public record Request(String table) {
    }

    /**
     * nulls·distinct가 null이면 DB가 그 집계를 거절한 것(error에 이유). key: 값이 모두 다르고 NULL이 없어 이 컬럼 하나로 행을 가릴 수 있다.
     */
    public record Column(String name, String type, Long nulls, Long distinct, Object min, Object max, Object avg,
                         boolean key, String error) {
    }

    /** committedOnly: 커밋하지 않은 변경은 빼고 센 것(DuckDB) */
    public record Profile(String table, long rows, List<Column> columns, long elapsedMs, boolean committedOnly) {
    }

    public record ValuesRequest(String table, String column) {
    }

    public record Value(Object value, long count) {
    }

    /**
     * 글자 컬럼 검사. padded: 앞이나 뒤에 공백이 있는 행 수(공백만 있는 값 포함).
     * caseGroups: 대소문자만 다른 값이 둘 이상 있는 묶음 수, caseExample: 그런 첫 묶음의 가장 작은 값과 가장 큰 값(없으면 null).
     */
    public record TextChecks(long padded, long caseGroups, List<Object> caseExample) {
    }

    /** groups: 서로 다른 값(NULL 포함)의 개수, rows: 전체 행 수. text: 가변 길이 글자 컬럼일 때만(아니면 null) */
    public record Values(String column, List<Value> values, long groups, long rows, TextChecks text, long elapsedMs) {
    }

    private final EngineManager manager;

    public ProfileService(EngineManager manager) {
        this.manager = manager;
    }

    public Profile profile(Request req) {
        return profile(manager.current(), req);
    }

    Profile profile(SqlEngine engine, Request req) {
        TableInfo table = SampleService.findTable(engine.listTables(), req == null ? null : req.table());
        String from = JdbcEngine.quote(table.name());
        List<TableInfo.Column> cols = table.columns();

        List<String> select = new ArrayList<>();
        select.add("COUNT(*)");
        for (TableInfo.Column c : cols) {
            select.addAll(aggregates(c));
        }
        long started = System.nanoTime();
        List<Object> line;
        List<String> errors = new ArrayList<>(cols.stream().map(c -> (String) null).toList());
        try {
            line = one(engine, "SELECT " + String.join(", ", select) + " FROM " + from);
        } catch (SqlTimeoutException e) {
            throw e;
        } catch (SqlEngineException e) {
            // 어느 컬럼이 거절됐는지 알 수 없으니 컬럼마다 따로 묻는다
            line = new ArrayList<>(one(engine, "SELECT COUNT(*) FROM " + from));
            for (int i = 0; i < cols.size(); i++) {
                TableInfo.Column c = cols.get(i);
                List<String> agg = aggregates(c);
                try {
                    line.addAll(one(engine, "SELECT " + String.join(", ", agg) + " FROM " + from));
                } catch (SqlTimeoutException t) {
                    throw t;
                } catch (SqlEngineException ce) {
                    errors.set(i, ce.getMessage());
                    // NULL 수는 IS NULL로 센다. 오라클 23ai는 CLOB에 COUNT(컬럼)도 거절하지만(ORA-22849) IS NULL은 모든 타입에 된다
                    Object nonNull = null;
                    try {
                        nonNull = one(engine, "SELECT COUNT(CASE WHEN " + JdbcEngine.quote(c.name()) + " IS NOT NULL THEN 1 END) FROM " + from).get(0);
                    } catch (SqlTimeoutException t) {
                        throw t;
                    } catch (SqlEngineException ignored) {
                        // 셀 수 없으면 비워 둔다
                    }
                    line.add(nonNull);
                    for (int k = 1; k < agg.size(); k++) {
                        line.add(null);
                    }
                }
            }
        }
        long elapsed = (System.nanoTime() - started) / 1_000_000;

        long rows = number(line.get(0));
        List<Column> out = new ArrayList<>();
        int at = 1;
        for (int i = 0; i < cols.size(); i++) {
            TableInfo.Column c = cols.get(i);
            boolean numeric = numeric(c.type());
            Object nonNull = line.get(at);
            Object distinct = line.get(at + 1);
            Object min = line.get(at + 2);
            Object max = line.get(at + 3);
            Object avg = numeric ? line.get(at + 4) : null;
            at += numeric ? 5 : 4;
            Long nulls = nonNull == null ? null : rows - number(nonNull);
            Long d = distinct == null ? null : number(distinct);
            boolean key = rows > 0 && nulls != null && nulls == 0 && d != null && d == rows;
            out.add(new Column(c.name(), c.type(), nulls, d, min, max, avg, key, errors.get(i)));
        }
        return new Profile(table.name(), rows, out, elapsed, engine.samplesSeeCommittedOnly());
    }

    public Values values(ValuesRequest req) {
        return values(manager.current(), req);
    }

    Values values(SqlEngine engine, ValuesRequest req) {
        TableInfo table = SampleService.findTable(engine.listTables(), req == null ? null : req.table());
        String column = JdbcEngine.quote(SampleService.findColumn(table, req.column()));
        String from = JdbcEngine.quote(table.name());
        // 그룹 수와 전체 행 수는 잘라 내기 전에 창 함수로 함께 센다(한 번만 읽는다). 같은 개수면 값 순서, NULL은 맨 뒤
        String sql = "SELECT v, n, COUNT(*) OVER () AS g, SUM(n) OVER () AS t FROM (SELECT " + column + " AS v, COUNT(*) AS n FROM "
                + from + " GROUP BY " + column + ") s ORDER BY n DESC, v ASC NULLS LAST FETCH FIRST " + TOP + " ROWS ONLY";
        long started = System.nanoTime();
        QueryResult r = engine.execute(sql, TOP, TIMEOUT_SECONDS);
        List<Value> values = new ArrayList<>();
        long groups = 0;
        long rows = 0;
        for (List<Object> row : r.rows()) {
            values.add(new Value(row.get(0), number(row.get(1))));
            groups = number(row.get(2));
            rows = number(row.get(3));
        }
        String name = SampleService.findColumn(table, req.column());
        String type = table.columns().stream().filter(c -> c.name().equals(name)).findFirst().map(TableInfo.Column::type).orElse(null);
        TextChecks text = text(type) ? textChecks(engine, from, column) : null;
        long elapsed = (System.nanoTime() - started) / 1_000_000;
        return new Values(name, values, groups, rows, text, elapsed);
    }

    /** 공백·대소문자 검사. 둘 다 DB가 전체 데이터로 센다 */
    private static TextChecks textChecks(SqlEngine engine, String from, String c) {
        // 공백만 있는 값은 TRIM하면 빈 글자(오라클·H2 오라클 모드는 NULL)가 되므로 그 경우도 센다
        long padded = number(one(engine, "SELECT COUNT(*) FROM " + from + " WHERE " + c + " IS NOT NULL AND (TRIM(" + c + ") IS NULL OR "
                + c + " <> TRIM(" + c + "))").get(0));
        String sql = "SELECT lo, hi, COUNT(*) OVER () AS g FROM (SELECT UPPER(" + c + ") AS u, MIN(" + c + ") AS lo, MAX(" + c + ") AS hi FROM "
                + from + " WHERE " + c + " IS NOT NULL GROUP BY UPPER(" + c + ") HAVING COUNT(DISTINCT " + c + ") > 1) s ORDER BY u FETCH FIRST 1 ROWS ONLY";
        QueryResult r = engine.execute(sql, 1, TIMEOUT_SECONDS);
        if (r.rows().isEmpty()) {
            return new TextChecks(padded, 0, null);
        }
        List<Object> row = r.rows().get(0);
        return new TextChecks(padded, number(row.get(2)), List.of(row.get(0), row.get(1)));
    }

    /** 공백·대소문자를 검사할 가변 길이 글자 컬럼. 고정 길이 CHAR는 원래 뒤를 공백으로 채우고, LOB은 비교할 수 없는 DB가 있다 */
    static boolean text(String type) {
        return type != null && TEXT.matcher(type.trim().toUpperCase(Locale.ROOT)).matches();
    }

    /** 이 컬럼의 집계: NULL 아닌 수, 서로 다른 값 수, 최솟값, 최댓값, 숫자면 평균 */
    private static List<String> aggregates(TableInfo.Column c) {
        String q = JdbcEngine.quote(c.name());
        List<String> out = new ArrayList<>(List.of("COUNT(" + q + ")", "COUNT(DISTINCT " + q + ")", "MIN(" + q + ")", "MAX(" + q + ")"));
        if (numeric(c.type())) {
            out.add("AVG(" + q + ")");
        }
        return out;
    }

    static boolean numeric(String type) {
        return type != null && NUMERIC.matcher(type.trim().toUpperCase(Locale.ROOT)).matches();
    }

    private static List<Object> one(SqlEngine engine, String sql) {
        QueryResult r = engine.execute(sql, 1, TIMEOUT_SECONDS);
        if (r.rows().isEmpty()) {
            throw new SqlEngineException("DB가 집계 결과를 돌려주지 않았습니다");
        }
        return r.rows().get(0);
    }

    private static long number(Object v) {
        if (v instanceof Number n) {
            return n.longValue();
        }
        if (v == null) {
            return 0;
        }
        return Long.parseLong(v.toString());
    }
}
