package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 결과가 0행일 때 어디서 행이 다 빠졌는지 찾는다.
 * FROM 첫 테이블에서 JOIN을 하나씩 이을 때마다, WHERE 조건(AND로 나눈 것)을 하나씩 더할 때마다 행 수를 세고,
 * 조건마다 그 조건 하나만 걸었을 때의 행 수도 센다. 처음 0이 되는 조건이 "컬럼 = 값" 꼴이면
 * 대소문자·앞뒤 공백만 다른 실제 값과, 그 컬럼에 자주 나오는 값을 함께 알려 준다.
 * 조건은 WHERE와 같은 검사를 거치고, 모두 조회(COUNT, GROUP BY)로만 묻는다.
 */
@Service
public class DiagnoseService {

    /** 힌트로 보여 줄 값의 수 */
    static final int VALUES = 5;

    public record Request(String with, String table, String subquery, String alias, List<FromChain.Item> joins,
                          List<String> conditions) {
    }

    /** FROM 첫 테이블, 그 뒤 JOIN마다: 여기까지 이은 행 수 */
    public record Step(String label, long rows) {
    }

    /** after: 앞 조건들과 함께 걸었을 때, alone: 이 조건 하나만 걸었을 때(둘 다 FROM·JOIN을 이은 행 기준) */
    public record Condition(String text, long after, long alone) {
    }

    public record ValueCount(Object value, long rows) {
    }

    /**
     * condition: 처음 0이 된 조건의 순서(0부터). column·value: 그 조건의 컬럼과 비교한 값(쓴 그대로).
     * near: 대소문자·앞뒤 공백만 다른 실제 값(글자 값일 때만), common: 그 컬럼에 자주 나오는 값.
     */
    public record Hint(int condition, String column, String value, List<ValueCount> near, List<ValueCount> common) {
    }

    public record Diagnosis(List<Step> steps, List<Condition> conditions, Hint hint) {
    }

    private static final String NAME = "(?:[\\p{L}_][\\p{L}\\p{N}_$#]*|\"[^\"]+\")";
    private static final String COLUMN = NAME + "(?:\\." + NAME + ")?";
    private static final String VALUE = "'(?:[^']|'')*'|-?\\d+(?:\\.\\d+)?";
    private static final Pattern COLUMN_FIRST = Pattern.compile("^\\s*(" + COLUMN + ")\\s*=\\s*(" + VALUE + ")\\s*$");
    private static final Pattern VALUE_FIRST = Pattern.compile("^\\s*(" + VALUE + ")\\s*=\\s*(" + COLUMN + ")\\s*$");

    private final EngineManager manager;

    public DiagnoseService(EngineManager manager) {
        this.manager = manager;
    }

    public Diagnosis empty(Request req) {
        SqlEngine engine = WithPrefixEngine.of(manager.current(), req.with());
        boolean derived = req.subquery() != null && !req.subquery().isBlank();
        List<TableInfo> tables = engine.listTables();
        List<FromChain.Part> parts = FromChain.parts(derived ? List.of() : tables, req.table(), req.subquery(), req.alias(),
                req.joins());
        List<String> conditions = req.conditions() == null ? List.of() : req.conditions();
        for (String c : conditions) {
            WhereGuard.check(c);
        }

        List<Step> steps = new ArrayList<>();
        for (int i = 0; i < parts.size(); i++) {
            FromChain.Part p = parts.get(i);
            String label = i == 0 ? p.name() : (p.cross() ? "CROSS" : p.kind()) + " JOIN " + p.name();
            steps.add(new Step(label, count(engine, FromChain.from(engine, parts.subList(0, i + 1), 0), null)));
        }
        String from = FromChain.from(engine, parts, 0);

        List<Condition> result = new ArrayList<>();
        Integer culprit = null;
        List<String> sofar = new ArrayList<>();
        for (int i = 0; i < conditions.size(); i++) {
            String c = conditions.get(i);
            sofar.add("(" + c + "\n)");
            long after = count(engine, from, String.join(" AND ", sofar));
            long alone = count(engine, from, "(" + c + "\n)");
            result.add(new Condition(c.strip(), after, alone));
            if (after == 0 && culprit == null && steps.get(steps.size() - 1).rows() > 0) {
                culprit = i;
            }
        }
        Hint hint = culprit == null ? null : hint(engine, from, culprit, conditions.get(culprit));
        return new Diagnosis(steps, result, hint);
    }

    private static long count(SqlEngine engine, String from, String where) {
        String sql = "SELECT COUNT(*) FROM " + from + (where == null ? "" : "\nWHERE " + where);
        return ((Number) engine.execute(sql, 1, SampleService.TIMEOUT_SECONDS).rows().get(0).get(0)).longValue();
    }

    /** "컬럼 = 값"(또는 "값 = 컬럼")이면 그 컬럼의 실제 값으로 힌트를 만든다. 다른 꼴이면 null. */
    private static Hint hint(SqlEngine engine, String from, int index, String condition) {
        String column;
        String literal;
        Matcher m = COLUMN_FIRST.matcher(condition);
        if (m.matches()) {
            column = m.group(1);
            literal = m.group(2);
        } else {
            m = VALUE_FIRST.matcher(condition);
            if (!m.matches()) {
                return null;
            }
            literal = m.group(1);
            column = m.group(2);
        }
        boolean text = literal.startsWith("'");
        String value = text ? literal.substring(1, literal.length() - 1).replace("''", "'") : literal;
        List<ValueCount> near = text
                ? values(engine, "SELECT " + column + ", COUNT(*) FROM " + from + "\nWHERE UPPER(TRIM(" + column + ")) = UPPER(TRIM("
                        + literal + ")) GROUP BY " + column + " ORDER BY 2 DESC, 1")
                : List.of();
        List<ValueCount> common = values(engine,
                "SELECT " + column + ", COUNT(*) FROM " + from + "\nGROUP BY " + column + " ORDER BY 2 DESC, 1");
        return new Hint(index, column, value, near, common);
    }

    private static List<ValueCount> values(SqlEngine engine, String sql) {
        QueryResult r = engine.execute(sql, VALUES, SampleService.TIMEOUT_SECONDS);
        List<ValueCount> out = new ArrayList<>();
        for (List<Object> row : r.rows()) {
            out.add(new ValueCount(row.get(0), ((Number) row.get(1)).longValue()));
        }
        return out;
    }
}
