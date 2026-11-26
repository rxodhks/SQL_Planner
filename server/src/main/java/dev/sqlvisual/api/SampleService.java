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
    /** 서브쿼리를 따로 실행해 보여 줄 행 수 */
    static final int SUBQUERY_ROWS = 6;

    /**
     * keep: 조건(WHERE)이 있을 때 행마다 DB가 판정한 통과 여부. 조건이 없으면 null.
     * rank: ORDER BY가 있을 때 행마다 DB가 정한 순위(0부터, 같은 값은 같은 순위). 없으면 null.
     * values: SELECT 식을 보냈을 때 행마다 DB가 계산한 값(식 순서대로). 없으면 null.
     */
    /** chunk: 데이터를 나눠 계산하는 중이면 지금 구간(이때 rows는 구간의 모든 행) */
    public record TableSample(String table, List<String> columns, List<List<Object>> rows, List<Boolean> keep,
                              List<Integer> rank, List<List<Object>> values, Chunk.Info chunk) {
        public TableSample(String table, List<String> columns, List<List<Object>> rows, List<Boolean> keep,
                           List<Integer> rank, List<List<Object>> values) {
            this(table, columns, rows, keep, rank, values, null);
        }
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
        return table(name, null, where, alias, orderBy, select, null);
    }

    /** subquery가 있으면 테이블 대신 그 서브쿼리(인라인 뷰)의 결과에서 고른다. */
    public TableSample table(String name, String subquery, String where, String alias, List<OrderItem> orderBy,
                             List<String> select, String with) {
        SqlEngine engine = WithPrefixEngine.of(manager.current(), with);
        boolean derived = subquery != null && !subquery.isBlank();
        FromChain.Part p = FromChain.first(derived ? List.of() : engine.listTables(), name, subquery, alias);
        // 데이터를 나눠 계산하는 중이면 대표 몇 행이 아니라 구간의 모든 행을 보여 준다.
        Chunk.Info chunk = Chunk.active() ? new Chunk.Info(Chunk.index(), Chunk.SIZE, wholeCount(engine, name, subquery)) : null;
        int rows = chunk == null ? ROWS : Chunk.SIZE;
        boolean judged = where != null && !where.isBlank();
        boolean ordered = orderBy != null && !orderBy.isEmpty();
        boolean computed = select != null && !select.isEmpty();
        if (!judged && !ordered && !computed) {
            QueryResult r = run(engine, "SELECT " + p.alias() + ".* FROM " + p.head(engine, rows), rows);
            return new TableSample(p.name(), r.columns(), r.rows(), null, null, null, chunk);
        }
        if (judged) {
            WhereGuard.check(where);
        }
        String a = p.alias();
        StringBuilder sql = new StringBuilder("SELECT " + a + ".*");
        if (judged) {
            sql.append(", ").append(keepColumn(where));
        }
        String values = computed ? valueColumns(select) : "";
        sql.append(values.isEmpty() ? "" : ", " + values);
        String query = sql + " FROM " + p.head(engine, rows);
        if (ordered) {
            // 정렬 기준 값을 먼저 열(SQLP_K1…)로 계산하고 바깥에서 순위를 매긴다.
            // 기준에 분석 함수가 있어도(ORDER BY rn 등) 분석 함수 안에 분석 함수가 들어가지 않는다.
            query = "SELECT \"SQLP_U\".*, DENSE_RANK() OVER (ORDER BY " + orderClause(orderBy, "\"SQLP_U\".") + ") - 1 AS " + RANK
                    + " FROM (" + sql + ", " + keyColumns(orderBy) + " FROM " + p.head(engine, rows) + ") \"SQLP_U\"";
        }
        QueryResult r = run(engine, query, rows);
        int keyCount = ordered ? orderBy.size() + 1 : 0;
        Part part = part(r, judged, computed ? select.size() : 0, keyCount);
        List<Integer> rank = ordered ? part.keys.stream().map(k -> ((Number) k.get(k.size() - 1)).intValue()).toList() : null;
        return new TableSample(p.name(), part.columns, part.rows, judged ? part.keep : null, rank,
                computed ? part.values : null, chunk);
    }

    /** 나누기 전 첫 테이블의 전체 행 수. 세는 것도 오래 걸리면 null(화면은 쪽 수를 ?로 둔다). */
    private static Long wholeCount(SqlEngine engine, String name, String subquery) {
        String source = subquery != null && !subquery.isBlank()
                ? "(" + FromChain.checkedSubquery(subquery) + "\n) \"SQLP_C\""
                : JdbcEngine.quote(findTable(engine.listTables(), name).name());
        try {
            return ((Number) engine.execute("SELECT COUNT(*) FROM " + source, 1, Chunk.COUNT_TIMEOUT_SECONDS).rows().get(0).get(0)).longValue();
        } catch (dev.sqlvisual.engine.SqlTimeoutException e) {
            return null;
        }
    }

    /** 서브쿼리 하나를 따로 실행한 결과. total은 전체 행 수. */
    /** chunk: 데이터를 나눠 계산하는 중이라 첫 테이블을 지금 구간으로 바꿔 실행했으면 그 구간 */
    public record SubquerySample(List<String> columns, List<List<Object>> rows, long total, Chunk.Info chunk) {
        public SubquerySample(List<String> columns, List<List<Object>> rows, long total) {
            this(columns, rows, total, null);
        }
    }

    /**
     * 문장 안 첫 테이블 이름의 자리(sql 기준 [start, end)). alias: 그 뒤에 별칭이 있는지.
     * 데이터를 나눠 계산하는 중이면 이 자리만 지금 구간으로 바꿔 실행한다.
     */
    public record Head(Integer start, Integer end, Boolean alias) {
    }

    private static final java.util.regex.Pattern TABLE_WORD = java.util.regex.Pattern.compile("[A-Za-z_][A-Za-z0-9_$#]*|\"[^\"]+\"");

    /** WHERE의 IN·EXISTS 서브쿼리나 인라인 뷰를 따로 실행해 본다(앞쪽 SUBQUERY_ROWS행과 전체 행 수). */
    public SubquerySample subquery(String sql) {
        return subquery(sql, null);
    }

    /** with가 있으면 그 WITH 절을 앞에 붙여 실행한다(서브쿼리가 WITH로 정의한 이름을 부를 수 있다). */
    public SubquerySample subquery(String sql, String with) {
        return subquery(sql, with, null);
    }

    /** 결과를 더 보여 줘야 할 때(계층 쿼리 등) 앞쪽 rows행까지 돌려준다. */
    static final int MAX_SUBQUERY_ROWS = 50;

    public SubquerySample subquery(String sql, String with, Integer rows) {
        return subquery(sql, with, rows, null);
    }

    public SubquerySample subquery(String sql, String with, Integer rows, Head head) {
        int limit = rows == null ? SUBQUERY_ROWS : Math.max(1, Math.min(rows, MAX_SUBQUERY_ROWS));
        String checked = FromChain.checkedSubquery(sql);
        SqlEngine engine = WithPrefixEngine.of(manager.current(), with);
        Chunk.Info chunk = null;
        if (Chunk.active() && head != null) {
            String missing = "구간으로 나눌 첫 테이블을 찾지 못했습니다";
            if (head.start() == null || head.end() == null || head.start() < 0 || head.end() > sql.length() || head.start() >= head.end()) {
                throw new SqlEngineException(missing);
            }
            String word = sql.substring(head.start(), head.end());
            if (!TABLE_WORD.matcher(word).matches()) {
                throw new SqlEngineException(missing);
            }
            boolean quoted = word.startsWith("\"");
            String name = quoted ? word.substring(1, word.length() - 1) : word;
            List<TableInfo> tables = engine.listTables();
            TableInfo t = (quoted
                    ? tables.stream().filter(x -> x.name().equals(name)).findFirst()
                    : tables.stream().filter(x -> x.name().equalsIgnoreCase(name)).findFirst())
                    .orElseThrow(() -> new SqlEngineException(missing));
            String quotedName = JdbcEngine.quote(t.name());
            String sliced = Chunk.slice(quotedName) + (Boolean.TRUE.equals(head.alias()) ? "" : " " + quotedName);
            checked = FromChain.checkedSubquery(sql.substring(0, head.start()) + sliced + sql.substring(head.end()));
            chunk = new Chunk.Info(Chunk.index(), Chunk.SIZE, wholeCount(engine, t.name(), null));
        }
        Whole w = whole(engine, checked, limit);
        return new SubquerySample(w.result().columns(), w.result().rows(), w.total(), chunk);
    }

    /** 문장 전체를 실행한 앞쪽 행과 전체 행 수 */
    record Whole(QueryResult result, long total) {
    }

    /** 같은 이름의 컬럼이 있어 감싸서 셀 수 없을 때 직접 세는 행 수의 한도 */
    static final int COUNT_CAP = 100_000;

    /**
     * 문장 전체를 실행한다. 보통은 감싸서(SELECT … FROM (문장)) 앞쪽 행과 COUNT(*)를 얻는다.
     * SELECT *로 두 테이블을 이은 결과처럼 같은 이름의 컬럼이 있으면 DB가 감싼 문장을 거절하므로,
     * 그때는 문장을 그대로 실행해 행을 얻고 수는 따로 센다. 문장 자체가 틀렸으면 그 문장의 DB 오류를 보여 준다.
     */
    static Whole whole(SqlEngine engine, String checked, int limit) {
        String source = "(" + checked + "\n) \"SQLP_SUB\"";
        try {
            QueryResult r = run(engine, "SELECT \"SQLP_SUB\".* FROM " + source, limit);
            return new Whole(r, countOf(engine, source));
        } catch (dev.sqlvisual.engine.SqlTimeoutException e) {
            throw e;
        } catch (SqlEngineException wrapped) {
            QueryResult r = run(engine, checked, limit);
            return new Whole(r, countRows(engine, checked, r.columns().size()));
        }
    }

    /** 문장의 행 수. COUNT(*)로 감싸 보고, 안 되면 컬럼 이름을 번호로 바꿔 감싸 보고, 그래도 안 되면 직접 센다. */
    static long countRows(SqlEngine engine, String checked, int columns) {
        try {
            return countOf(engine, "(" + checked + "\n) \"SQLP_SUB\"");
        } catch (dev.sqlvisual.engine.SqlTimeoutException e) {
            throw e;
        } catch (SqlEngineException ignored) {
            // 아래에서 다른 방법으로 센다
        }
        List<String> names = new ArrayList<>();
        for (int i = 1; i <= columns; i++) {
            names.add("\"SQLP_C" + i + "\"");
        }
        try {
            return countOf(engine, "(" + checked + "\n) \"SQLP_SUB\"(" + String.join(", ", names) + ")");
        } catch (dev.sqlvisual.engine.SqlTimeoutException e) {
            throw e;
        } catch (SqlEngineException ignored) {
            // 오라클은 인라인 뷰에 컬럼 이름 목록을 붙일 수 없다. 직접 센다.
        }
        QueryResult all = engine.execute(checked, COUNT_CAP + 1, TIMEOUT_SECONDS);
        if (all.rows().size() > COUNT_CAP) {
            throw new SqlEngineException("같은 이름의 컬럼이 있어 전체 행 수를 세지 못했습니다(" + COUNT_CAP + "행이 넘습니다)");
        }
        return all.rows().size();
    }

    private static long countOf(SqlEngine engine, String source) {
        return ((Number) run(engine, "SELECT COUNT(*) FROM " + source, 1).rows().get(0).get(0)).longValue();
    }

    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn) {
        return join(leftName, rightName, leftColumn, rightColumn, null, null, null, null);
    }

    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn,
                           String where, String leftAlias, String rightAlias) {
        return join(leftName, rightName, leftColumn, rightColumn, where, leftAlias, rightAlias, null);
    }

    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn,
                           String where, String leftAlias, String rightAlias, List<OrderItem> orderBy) {
        return join(leftName, rightName, leftColumn, rightColumn, where, leftAlias, rightAlias, orderBy, null);
    }

    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn,
                           String where, String leftAlias, String rightAlias, List<OrderItem> orderBy,
                           List<String> select) {
        return join(new JoinSpec(leftName, null, leftAlias, null, rightName, null, rightAlias, null, false,
                leftColumn, rightColumn, where, orderBy, select, null));
    }

    /**
     * 조인을 묻는 것. 왼쪽은 첫 항목(left)과 그 뒤에 이미 이은 항목들(prior), 오른쪽은 이번에 잇는 항목(right).
     * on은 사용자가 쓴 조건 그대로(테이블은 별칭으로 부른다), cross면 조건 없이 모든 짝.
     * on도 cross도 없으면 leftColumn = rightColumn으로 잇는다(두 테이블일 때).
     */
    public record JoinSpec(String left, String leftSubquery, String leftAlias, List<FromChain.Item> prior,
                           String right, String rightSubquery, String rightAlias, String on, boolean cross,
                           String leftColumn, String rightColumn, String where, List<OrderItem> orderBy,
                           List<String> select, String with) {
    }

    /** 이번에 잇는 항목(right)을 조인 종류 없이 FROM 항목으로. 짝을 찾는 조건은 condition에서 따로 만든다. */
    static List<FromChain.Part> leftParts(List<TableInfo> tables, JoinSpec s) {
        return FromChain.parts(tables, s.left(), s.leftSubquery(), s.leftAlias(), s.prior());
    }

    /** 짝을 찾는 조건. 사용자가 쓴 ON, CROSS(모두 짝), 또는 두 컬럼이 같다는 조건. */
    static String condition(List<TableInfo> tables, JoinSpec s, List<FromChain.Part> left, FromChain.Part right) {
        if (s.cross()) {
            return "1=1";
        }
        if (s.on() != null && !s.on().isBlank()) {
            WhereGuard.check(s.on());
            return "(" + s.on() + "\n)";
        }
        if (left.size() != 1 || left.get(0).derived() || right.derived()) {
            throw new SqlEngineException("ON 조건이 없습니다");
        }
        TableInfo lt = findTable(tables, left.get(0).name());
        TableInfo rt = findTable(tables, right.name());
        return left.get(0).alias() + "." + JdbcEngine.quote(findColumn(lt, s.leftColumn())) + " = " + right.alias() + "."
                + JdbcEngine.quote(findColumn(rt, s.rightColumn()));
    }

    /**
     * 짝 있는 행과 없는 행이 섞이도록 고른다.
     * 왼쪽에서 짝 없는 행 최대 2행, 남은 자리(5행까지)는 실제 조인 결과의 짝, 오른쪽에서 짝 없는 행 최대 2행.
     * 인덱스 없는 큰 테이블(가져온 CSV)에서도 빠르도록 후보는 앞쪽 CANDIDATES행으로 한정한다.
     * 짝 여부는 상대 전체와 비교하므로 보여 주는 짝·짝 없음은 실제와 같다(CROSS는 모두 짝이므로 상대도 앞쪽만 읽는다).
     * 짝 없는 행은 상대 열을 NULL로 둔 채 WHERE·SELECT·ORDER BY 식을 판정한다.
     * 왼쪽에 항목이 여럿이면(세 테이블 이상) 그 항목들을 이은 결과가 왼쪽이다.
     */
    public JoinSample join(JoinSpec s) {
        SqlEngine engine = WithPrefixEngine.of(manager.current(), s.with());
        List<TableInfo> tables = engine.listTables();
        List<FromChain.Part> left = leftParts(tables, s);
        FromChain.Part right = FromChain.first(tables, s.right(), s.rightSubquery(), s.rightAlias());
        String cond = condition(tables, s, left, right);

        boolean judged = s.where() != null && !s.where().isBlank();
        boolean ordered = s.orderBy() != null && !s.orderBy().isEmpty();
        boolean computed = s.select() != null && !s.select().isEmpty();
        if (judged) {
            WhereGuard.check(s.where());
        }
        String leftHead = FromChain.from(engine, left, CANDIDATES);
        String leftFull = FromChain.from(engine, left, 0);
        String leftCols = FromChain.all(left);
        String ra = right.alias();
        String rightHead = right.head(engine, CANDIDATES);
        // CROSS는 모든 행이 짝이므로 짝도 오른쪽 앞쪽에서만 고른다.
        String rightForPairs = s.cross() ? rightHead : right.full();

        // 판정 열 뒤에 정렬 기준 값(SQLP_K1…)을 붙여, 같은 기준으로 세운 순서표에서 순위를 찾는다.
        StringBuilder extra = new StringBuilder();
        if (judged) {
            extra.append(", ").append(keepColumn(s.where()));
        }
        String values = computed ? valueColumns(s.select()) : "";
        extra.append(values.isEmpty() ? "" : ", " + values);
        int valueCount = computed ? s.select().size() : 0;
        String keys = ordered ? keyColumns(s.orderBy()) : "";
        extra.append(keys.isEmpty() ? "" : ", " + keys);
        int keyCount = ordered ? s.orderBy().size() : 0;

        // 짝이 없는 행: 상대 쪽에 조건을 만족하는 행이 없다. 상대 열은 ON 1=0으로 붙여 NULL로 둔다.
        // 안쪽 서브쿼리의 별칭이 바깥의 같은 별칭을 가리므로 조건은 안쪽 행을 본다.
        String noRight = " WHERE NOT EXISTS (SELECT 1 FROM " + right.full() + " WHERE " + cond + ")";
        String noLeft = " WHERE NOT EXISTS (SELECT 1 FROM " + leftFull + " WHERE " + cond + ")";
        Part leftOnly = part(run(engine, "SELECT " + leftCols + extra + " FROM " + leftHead
                + FromChain.nullRows(List.of(right)) + noRight, UNMATCHED), judged, valueCount, keyCount);
        Part rightOnly = part(run(engine, "SELECT " + ra + ".*" + extra + " FROM " + rightHead
                + FromChain.nullRows(left) + noLeft, UNMATCHED), judged, valueCount, keyCount);
        int room = ROWS - leftOnly.rows.size();
        String pairFrom = leftHead + " INNER JOIN " + rightForPairs + " ON " + cond;
        Part pairs = part(run(engine, "SELECT " + leftCols + ", " + ra + ".*" + extra + " FROM " + pairFrom, room),
                judged, valueCount, keyCount);

        Ranker ranker = null;
        if (ordered) {
            // 대표 행은 모두 이 세 묶음 안에 있다: 짝, 왼쪽 후보 중 짝 없는 행, 오른쪽 후보 중 짝 없는 행.
            String universe = "SELECT " + keys + " FROM " + pairFrom
                    + " UNION ALL SELECT " + keys + " FROM " + leftHead + FromChain.nullRows(List.of(right)) + noRight
                    + " UNION ALL SELECT " + keys + " FROM " + rightHead + FromChain.nullRows(left) + noLeft;
            QueryResult sorted = run(engine, "SELECT " + keyNames(s.orderBy().size(), "u.") + " FROM (" + universe
                    + ") u ORDER BY " + orderClause(s.orderBy(), "u."), ORDER_UNIVERSE);
            ranker = new Ranker(sorted.rows());
        }
        int at = leftOnly.columns.size();
        List<Pair> matched = new ArrayList<>();
        for (int i = 0; i < pairs.rows.size(); i++) {
            List<Object> row = pairs.rows.get(i);
            matched.add(new Pair(row.subList(0, at), row.subList(at, row.size()), judged ? pairs.keep.get(i) : null,
                    ranker == null ? null : ranker.rank(pairs.keys.get(i)), computed ? pairs.values.get(i) : null));
        }
        return new JoinSample(new Side(FromChain.names(left), leftOnly.columns), new Side(right.name(), rightOnly.columns),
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
    static String keyColumns(List<OrderItem> items) {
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
