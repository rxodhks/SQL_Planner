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

    /** keep: 조건(WHERE)이 있을 때 행마다 DB가 판정한 통과 여부. 조건이 없으면 null. */
    public record TableSample(String table, List<String> columns, List<List<Object>> rows, List<Boolean> keep) {
    }

    public record Side(String table, List<String> columns) {
    }

    public record Pair(List<Object> left, List<Object> right, Boolean keep) {
    }

    public record JoinSample(Side left, Side right, List<Pair> matched,
                             List<List<Object>> leftOnly, List<List<Object>> rightOnly,
                             List<Boolean> leftOnlyKeep, List<Boolean> rightOnlyKeep) {
    }

    /** 판정 열 이름. 사용자 컬럼과 겹치지 않게 붙인다. */
    private static final String KEEP = "\"SQLP_KEEP\"";

    private final EngineManager manager;

    public SampleService(EngineManager manager) {
        this.manager = manager;
    }

    public TableSample table(String name) {
        return table(name, null, null);
    }

    /**
     * 테이블의 대표 행. 조건이 있으면 같은 행에 대해 조건 통과 여부를 DB가 판정한다.
     * alias는 조건에서 테이블을 부르는 이름(별칭 또는 쓴 그대로의 테이블 이름).
     */
    public TableSample table(String name, String where, String alias) {
        SqlEngine engine = manager.current();
        TableInfo t = findTable(engine.listTables(), name);
        String quoted = JdbcEngine.quote(t.name());
        if (where == null || where.isBlank()) {
            QueryResult r = run(engine, "SELECT * FROM " + quoted, ROWS);
            return new TableSample(t.name(), r.columns(), r.rows(), null);
        }
        WhereGuard.check(where);
        String a = alias == null || alias.isBlank() ? quoted : WhereGuard.alias(alias);
        QueryResult r = run(engine, "SELECT " + a + ".*, " + keepColumn(where) + " FROM " + engine.firstRows(quoted, ROWS)
                + " " + a, ROWS);
        Split split = split(r);
        return new TableSample(t.name(), split.columns, split.rows, split.keep);
    }

    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn) {
        return join(leftName, rightName, leftColumn, rightColumn, null, null, null);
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
                           String where, String leftAlias, String rightAlias) {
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
        if (!judged) {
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
                matched.add(new Pair(row.subList(0, at), row.subList(at, row.size()), null));
            }
            return new JoinSample(new Side(left.name(), leftOnly.columns()), new Side(right.name(), rightOnly.columns()),
                    matched, leftOnly.rows(), rightOnly.rows(), null, null);
        }

        WhereGuard.check(where);
        String la = leftAlias == null || leftAlias.isBlank() ? lt : WhereGuard.alias(leftAlias);
        String ra = rightAlias == null || rightAlias.isBlank() ? rt : WhereGuard.alias(rightAlias);
        String keep = keepColumn(where);
        Split leftOnly = split(run(engine, "SELECT " + la + ".*, " + keep + " FROM " + leftHead + " " + la
                + " LEFT JOIN " + rt + " " + ra + " ON " + la + "." + lc + " = " + ra + "." + rc
                + " WHERE " + ra + "." + rc + " IS NULL", UNMATCHED));
        Split rightOnly = split(run(engine, "SELECT " + ra + ".*, " + keep + " FROM " + rightHead + " " + ra
                + " LEFT JOIN " + lt + " " + la + " ON " + la + "." + lc + " = " + ra + "." + rc
                + " WHERE " + la + "." + lc + " IS NULL", UNMATCHED));
        int room = ROWS - leftOnly.rows.size();
        Split pairs = split(run(engine, "SELECT " + la + ".*, " + ra + ".*, " + keep + " FROM " + leftHead + " " + la
                + " INNER JOIN " + rt + " " + ra + " ON " + la + "." + lc + " = " + ra + "." + rc, room));
        int at = leftOnly.columns.size();
        List<Pair> matched = new ArrayList<>();
        for (int i = 0; i < pairs.rows.size(); i++) {
            List<Object> row = pairs.rows.get(i);
            matched.add(new Pair(row.subList(0, at), row.subList(at, row.size()), pairs.keep.get(i)));
        }
        return new JoinSample(new Side(left.name(), leftOnly.columns), new Side(right.name(), rightOnly.columns),
                matched, leftOnly.rows, rightOnly.rows, leftOnly.keep, rightOnly.keep);
    }

    private static String keepColumn(String where) {
        // 조건 끝에 -- 주석이 있어도 닫는 괄호가 주석이 되지 않도록 줄을 바꾼다.
        return "CASE WHEN (" + where + "\n) THEN 1 ELSE 0 END AS " + KEEP;
    }

    private record Split(List<String> columns, List<List<Object>> rows, List<Boolean> keep) {
    }

    /** 마지막 열(판정)을 떼어 낸다. */
    private static Split split(QueryResult r) {
        if (r.columns().isEmpty()) {
            return new Split(List.of(), List.of(), List.of());
        }
        int last = r.columns().size() - 1;
        List<List<Object>> rows = new ArrayList<>();
        List<Boolean> keep = new ArrayList<>();
        for (List<Object> row : r.rows()) {
            rows.add(row.subList(0, last));
            keep.add(row.get(last) instanceof Number n && n.intValue() == 1);
        }
        return new Split(r.columns().subList(0, last), rows, keep);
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
