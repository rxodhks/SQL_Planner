package dev.sqlvisual.api;

import dev.sqlvisual.engine.JdbcEngine;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import dev.sqlvisual.engine.TableInfo;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * FROM 절을 만든다. 테이블 또는 인라인 뷰(FROM 속 서브쿼리)를 차례로 잇고, 둘째부터는 조인 종류와 ON 조건을 붙인다.
 * 이름은 테이블 목록과 대조해 실제 이름으로 바꾸고, 서브쿼리·ON 조건은 WHERE와 같은 검사를 거친다.
 * 별칭(또는 테이블을 부르는 이름)은 사용자가 쓴 그대로 쓴다. 조건이 그 이름으로 테이블을 부르기 때문이다.
 */
final class FromChain {

    /**
     * FROM의 항목 하나. table 또는 subquery 중 하나. 첫 항목이 아니면 kind(INNER, LEFT, RIGHT, FULL, CROSS)와
     * on(CROSS가 아니면 필요)을 쓴다.
     */
    public record Item(String table, String subquery, String alias, String kind, String on) {
    }

    /** 검사를 마친 항목. source는 FROM에 놓을 것(따옴표 친 테이블 이름 또는 괄호로 감싼 서브쿼리). */
    record Part(String name, String source, String alias, boolean derived, String kind, String on) {

        boolean cross() {
            return "CROSS".equals(kind);
        }

        /** 앞쪽 몇 행만 읽는 FROM 자리(별칭 포함). 인라인 뷰는 안쪽에도 이름을 붙여 둔다. */
        String head(SqlEngine engine, int n) {
            return engine.firstRows(derived ? source + " \"SQLP_SRC\"" : source, n) + " " + alias;
        }

        String full() {
            return source + " " + alias;
        }

        /** 조인 조건. CROSS는 모든 짝이 맞는다. */
        String condition() {
            return cross() ? "1=1" : "(" + on + "\n)";
        }
    }

    static final Set<String> KINDS = Set.of("INNER", "LEFT", "RIGHT", "FULL", "CROSS");
    private static final Pattern STARTS_LIKE_QUERY = Pattern.compile("^\\s*\\(*\\s*(SELECT|WITH|VALUES|PIVOT|UNPIVOT|FROM)\\b",
            Pattern.CASE_INSENSITIVE);

    private FromChain() {
    }

    /** 첫 항목(조인 종류 없음). */
    static Part first(List<TableInfo> tables, String table, String subquery, String alias) {
        return part(tables, new Item(table, subquery, alias, null, null), true);
    }

    /** 둘째 이후 항목. */
    static Part next(List<TableInfo> tables, Item item) {
        return part(tables, item, false);
    }

    static List<Part> parts(List<TableInfo> tables, String table, String subquery, String alias, List<Item> prior) {
        List<Part> out = new ArrayList<>();
        out.add(first(tables, table, subquery, alias));
        if (prior != null) {
            for (Item item : prior) {
                out.add(next(tables, item));
            }
        }
        return out;
    }

    private static Part part(List<TableInfo> tables, Item item, boolean first) {
        boolean derived = item.subquery() != null && !item.subquery().isBlank();
        String name;
        String source;
        String alias;
        if (derived) {
            source = "(" + checkedSubquery(item.subquery()) + "\n)";
            alias = item.alias() == null || item.alias().isBlank() ? "\"SQLP_V\"" : WhereGuard.alias(item.alias());
            name = item.alias() == null || item.alias().isBlank() ? "인라인 뷰" : item.alias();
        } else {
            TableInfo t = SampleService.findTable(tables, item.table());
            name = t.name();
            source = JdbcEngine.quote(t.name());
            alias = item.alias() == null || item.alias().isBlank() ? source : WhereGuard.alias(item.alias());
        }
        if (first) {
            // 데이터를 나눠 계산하는 중이면 첫 테이블은 지금 구간만 읽는다.
            if (Chunk.active()) {
                return new Part(name, Chunk.slice(source), alias, true, null, null);
            }
            return new Part(name, source, alias, derived, null, null);
        }
        String kind = item.kind() == null ? "INNER" : item.kind().trim().toUpperCase(Locale.ROOT);
        if (!KINDS.contains(kind)) {
            throw new SqlEngineException("조인 종류는 INNER, LEFT, RIGHT, FULL, CROSS 중 하나여야 합니다");
        }
        String on = null;
        if (!kind.equals("CROSS")) {
            if (item.on() == null || item.on().isBlank()) {
                throw new SqlEngineException(name + "를 잇는 ON 조건이 없습니다");
            }
            WhereGuard.check(item.on());
            on = item.on();
        }
        return new Part(name, source, alias, derived, kind, on);
    }

    /** 인라인 뷰·서브쿼리: 조회 문장만, WHERE와 같은 검사를 거친다. */
    static String checkedSubquery(String sql) {
        if (sql == null || sql.isBlank()) {
            throw new SqlEngineException("서브쿼리가 비어 있습니다");
        }
        WhereGuard.check(sql);
        if (!STARTS_LIKE_QUERY.matcher(WhereGuard.codeOnly(sql)).find()) {
            throw new SqlEngineException("서브쿼리는 SELECT, WITH, VALUES 같은 조회여야 합니다");
        }
        return sql;
    }

    /** 앞 항목들에 이 항목을 잇는 조인 절(앞에 공백 포함). */
    static String joinClause(Part p, String source) {
        if (p.cross()) {
            return " CROSS JOIN " + source;
        }
        String k = p.kind().equals("INNER") ? "INNER" : p.kind() + " OUTER";
        return " " + k + " JOIN " + source + " ON " + p.condition();
    }

    /** 항목들을 이은 FROM 자리. headRows가 0보다 크면 첫 항목은 앞쪽 그만큼만 읽는다. */
    static String from(SqlEngine engine, List<Part> parts, int headRows) {
        Part first = parts.get(0);
        StringBuilder sb = new StringBuilder(headRows > 0 ? first.head(engine, headRows) : first.full());
        for (int i = 1; i < parts.size(); i++) {
            sb.append(joinClause(parts.get(i), parts.get(i).full()));
        }
        return sb.toString();
    }

    /** 각 항목의 모든 열: a.*, b.* */
    static String all(List<Part> parts) {
        List<String> out = new ArrayList<>();
        for (Part p : parts) {
            out.add(p.alias() + ".*");
        }
        return String.join(", ", out);
    }

    /** 항목들을 NULL 한 행으로 붙인다(짝 없는 행에서 상대 열을 NULL로 두고 판정할 때). */
    static String nullRows(List<Part> parts) {
        StringBuilder sb = new StringBuilder();
        for (Part p : parts) {
            sb.append(" LEFT JOIN ").append(p.full()).append(" ON 1=0");
        }
        return sb.toString();
    }

    /**
     * GROUP BY·행 개수 제한처럼 전체 데이터에서 계산할 때 쓰는 FROM 항목들.
     * right가 없으면 왼쪽 항목들만. 있으면 joinKind로 잇고, 조건은 on(또는 cross, 또는 leftColumn = rightColumn).
     */
    static List<Part> whole(List<TableInfo> tables, String left, String leftSubquery, String leftAlias, List<Item> prior,
                            String right, String rightSubquery, String rightAlias, String joinKind, String on,
                            Boolean cross, String leftColumn, String rightColumn) {
        List<Part> parts = parts(tables, left, leftSubquery, leftAlias, prior);
        boolean hasRight = (right != null && !right.isBlank()) || (rightSubquery != null && !rightSubquery.isBlank());
        if (!hasRight) {
            return parts;
        }
        String kind = joinKind == null ? "INNER" : joinKind.trim().toUpperCase(Locale.ROOT);
        if (kind.equals("CROSS") || Boolean.TRUE.equals(cross)) {
            parts.add(next(tables, new Item(right, rightSubquery, rightAlias, "CROSS", null)));
            return parts;
        }
        if (!KINDS.contains(kind)) {
            throw new SqlEngineException("조인 종류는 INNER, LEFT, RIGHT, FULL, CROSS 중 하나여야 합니다");
        }
        String condition = on;
        if (condition == null || condition.isBlank()) {
            Part l = parts.get(0);
            Part r = first(tables, right, rightSubquery, rightAlias);
            if (parts.size() != 1 || l.derived() || r.derived()) {
                throw new SqlEngineException("ON 조건이 없습니다");
            }
            condition = l.alias() + "." + JdbcEngine.quote(SampleService.findColumn(SampleService.findTable(tables, l.name()), leftColumn))
                    + " = " + r.alias() + "." + JdbcEngine.quote(SampleService.findColumn(SampleService.findTable(tables, r.name()), rightColumn));
        }
        parts.add(next(tables, new Item(right, rightSubquery, rightAlias, kind, condition)));
        return parts;
    }

    static String names(List<Part> parts) {
        List<String> out = new ArrayList<>();
        for (Part p : parts) {
            out.add(p.name());
        }
        return String.join(" ⋈ ", out);
    }
}
