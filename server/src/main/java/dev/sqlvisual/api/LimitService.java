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
import java.util.Set;
import java.util.TreeSet;

/**
 * 행 개수 제한(FETCH FIRST, LIMIT, OFFSET, ROWNUM)을 보여 줄 재료.
 * 대표 행 5개가 아니라 실제 결과의 순서(WHERE와 ORDER BY를 적용한 순서)에서 잘리는 곳 근처의 행을 DB에서 읽는다.
 * 남는 행 수는 사용자가 쓴 문법 그대로 DB에 물어 센다. 그래서 그 DB가 받지 않는 문법이면 오류가 그대로 보인다.
 * ROWNUM은 ORDER BY보다 먼저 붙으므로, 읽은 순서로 자른 뒤 남은 행을 정렬한 결과(sorted)를 따로 준다.
 */
@Service
public class LimitService {

    /** 이 위치보다 뒤까지 읽어야 하면 미리 보여 주지 않는다. */
    static final int MAX_POSITION = 10_000;
    /** ROWNUM 뒤 정렬 결과로 보여 줄 행 수 */
    static final int SORTED_ROWS = 5;

    private static final Set<String> KINDS = Set.of("INNER", "LEFT", "RIGHT", "FULL");
    private static final Set<String> SYNTAX = Set.of("FETCH", "LIMIT", "ROWNUM");

    /** count가 null이면 OFFSET만 쓴 것. select는 결과 컬럼 식(*는 화면에서 펼쳐 보낸다). */
    public record LimitRequest(String left, String right, String leftColumn, String rightColumn, String joinKind,
                               String leftAlias, String rightAlias, String where, List<SampleService.OrderItem> orderBy,
                               List<String> select, Integer count, Integer offset, String syntax) {
    }

    /** pos: 결과 순서에서의 위치(0부터). state: skipped(OFFSET으로 건너뜀), kept(남음), cut(잘림). */
    public record LimitRow(int pos, String state, List<Object> values) {
    }

    /**
     * total: 제한 전 행 수, resultCount: 제한 뒤 남는 행 수(DB가 센 것).
     * sorted: ROWNUM과 ORDER BY를 함께 쓴 경우 남은 행을 정렬한 결과의 앞부분. 아니면 null.
     */
    public record LimitSample(long total, long resultCount, int offset, Integer count, List<LimitRow> rows,
                              List<List<Object>> sorted) {
    }

    private final EngineManager manager;

    public LimitService(EngineManager manager) {
        this.manager = manager;
    }

    public LimitSample limit(LimitRequest req) {
        String syntax = req.syntax() == null ? "" : req.syntax().trim().toUpperCase(Locale.ROOT);
        if (!SYNTAX.contains(syntax)) {
            throw new SqlEngineException("행 개수 제한은 FETCH, LIMIT, ROWNUM 중 하나여야 합니다");
        }
        Integer count = req.count();
        int offset = req.offset() == null ? 0 : req.offset();
        if ((count != null && count < 0) || offset < 0) {
            throw new SqlEngineException("행 개수와 OFFSET은 0 이상이어야 합니다");
        }
        if (count == null && !syntax.equals("FETCH")) {
            throw new SqlEngineException("남길 행 수가 없습니다");
        }
        if (syntax.equals("ROWNUM") && offset != 0) {
            throw new SqlEngineException("ROWNUM에는 OFFSET이 없습니다");
        }
        if ((long) offset + (count == null ? 0 : count) > MAX_POSITION) {
            throw new SqlEngineException("OFFSET·행 개수가 " + MAX_POSITION + "보다 커서 미리 보여 주지 않습니다");
        }
        if (req.select() == null || req.select().isEmpty()) {
            throw new SqlEngineException("SELECT 항목이 없습니다");
        }
        String values = SampleService.valueColumns(req.select());
        boolean judged = req.where() != null && !req.where().isBlank();
        if (judged) {
            WhereGuard.check(req.where());
        }
        boolean ordered = req.orderBy() != null && !req.orderBy().isEmpty();
        String order = ordered ? " ORDER BY " + SampleService.orderClause(req.orderBy(), null) : "";

        SqlEngine engine = manager.current();
        String from = from(engine, req);
        String where = judged ? " WHERE (" + req.where() + "\n)" : "";
        int width = req.select().size();

        long total = number(engine.execute("SELECT COUNT(*) FROM " + from + where, 1, SampleService.TIMEOUT_SECONDS));

        List<List<Object>> read;
        long resultCount;
        List<List<Object>> sorted = null;
        int end;
        if (syntax.equals("ROWNUM")) {
            // ROWNUM은 WHERE를 통과한 행에 읽은 순서로 붙는다. 그 값을 그대로 DB에 받아 위치로 쓴다.
            QueryResult r = engine.execute("SELECT " + values + ", ROWNUM AS \"SQLP_POS\" FROM " + from + where,
                    count + 2, SampleService.TIMEOUT_SECONDS);
            read = new ArrayList<>();
            for (List<Object> row : r.rows()) {
                read.add(row.subList(0, width));
            }
            String limited = (judged ? " WHERE (" + req.where() + "\n) AND " : " WHERE ") + "ROWNUM <= " + count;
            resultCount = number(engine.execute("SELECT COUNT(*) FROM " + from + limited, 1, SampleService.TIMEOUT_SECONDS));
            if (ordered) {
                sorted = engine.execute("SELECT " + values + " FROM " + from + limited + order, SORTED_ROWS,
                        SampleService.TIMEOUT_SECONDS).rows();
            }
            end = Math.min(count, read.size());
        } else {
            String clause = clause(syntax, count, offset);
            resultCount = number(engine.execute("SELECT COUNT(*) FROM (SELECT 1 AS \"SQLP_ONE\" FROM " + from + where
                    + order + clause + ") q", 1, SampleService.TIMEOUT_SECONDS));
            int upTo = offset + (count == null ? 3 : count) + 2;
            read = engine.execute("SELECT " + values + " FROM " + from + where + order, upTo,
                    SampleService.TIMEOUT_SECONDS).rows();
            end = count == null ? read.size() : (int) Math.min((long) offset + count, read.size());
        }

        // 건너뛰는 끝 2행, 남는 처음 3행과 끝 2행, 잘리는 처음 2행
        Set<Integer> show = new TreeSet<>();
        for (int p : new int[] {offset - 2, offset - 1, offset, offset + 1, offset + 2, end - 2, end - 1, end, end + 1}) {
            if (p >= 0 && p < read.size()) {
                show.add(p);
            }
        }
        List<LimitRow> rows = new ArrayList<>();
        for (int p : show) {
            String state = p < offset ? "skipped" : p < end ? "kept" : "cut";
            rows.add(new LimitRow(p, state, read.get(p)));
        }
        return new LimitSample(total, resultCount, offset, count, rows, sorted);
    }

    /** 사용자가 쓴 문법 그대로의 제한 절. 숫자만 넣으므로 다른 것이 끼어들 수 없다. */
    private static String clause(String syntax, Integer count, int offset) {
        if (syntax.equals("LIMIT")) {
            return " LIMIT " + count + (offset > 0 ? " OFFSET " + offset : "");
        }
        return (offset > 0 ? " OFFSET " + offset + " ROWS" : "") + (count == null ? "" : " FETCH FIRST " + count + " ROWS ONLY");
    }

    private static String from(SqlEngine engine, LimitRequest req) {
        List<TableInfo> tables = engine.listTables();
        TableInfo left = SampleService.findTable(tables, req.left());
        String lt = JdbcEngine.quote(left.name());
        String la = alias(req.leftAlias(), lt);
        if (req.right() == null || req.right().isBlank()) {
            return lt + " " + la;
        }
        TableInfo right = SampleService.findTable(tables, req.right());
        String kind = req.joinKind() == null ? "INNER" : req.joinKind().trim().toUpperCase(Locale.ROOT);
        if (!KINDS.contains(kind)) {
            throw new SqlEngineException("조인 종류는 INNER, LEFT, RIGHT, FULL 중 하나여야 합니다");
        }
        String rt = JdbcEngine.quote(right.name());
        String ra = alias(req.rightAlias(), rt);
        String lc = JdbcEngine.quote(SampleService.findColumn(left, req.leftColumn()));
        String rc = JdbcEngine.quote(SampleService.findColumn(right, req.rightColumn()));
        return lt + " " + la + " " + (kind.equals("INNER") ? "INNER" : kind + " OUTER") + " JOIN " + rt + " " + ra
                + " ON " + la + "." + lc + " = " + ra + "." + rc;
    }

    private static String alias(String alias, String quotedTable) {
        return alias == null || alias.isBlank() ? quotedTable : WhereGuard.alias(alias);
    }

    private static long number(QueryResult r) {
        return ((Number) r.rows().get(0).get(0)).longValue();
    }
}
