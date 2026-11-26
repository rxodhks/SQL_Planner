package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.JdbcEngine;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

/**
 * 집합 연산(UNION·INTERSECT·MINUS·EXCEPT)을 보여 줄 재료.
 * 가지(각 SELECT)마다 앞쪽 몇 행을, 전체 문장은 쓴 그대로 실행한 결과를 DB에서 읽는다.
 * 가지의 행이 최종 결과에 남는지도 DB가 판정한다(같은 자리의 값이 모두 같은 행이 결과에 있는지, NULL끼리도 같다고 본다).
 */
@Service
public class SetOpService {

    static final int BRANCH_ROWS = 5;
    static final int RESULT_ROWS = 6;

    /** with: 앞의 WITH 절(있으면), branches: 각 SELECT, whole: 문장 전체, resultRows: 최종 결과 행 수(없으면 6, 최대 50) */
    public record SetOpRequest(String with, List<String> branches, String whole, Integer resultRows) {
    }

    /** inResult: 그 행이 최종 결과에 있는지 */
    public record Branch(List<String> columns, List<List<Object>> rows, List<Boolean> inResult, long total) {
    }

    public record SetOpSample(List<Branch> branches, List<String> columns, List<List<Object>> rows, long total) {
    }

    private final EngineManager manager;

    public SetOpService(EngineManager manager) {
        this.manager = manager;
    }

    public SetOpSample setop(SetOpRequest req) {
        if (req.branches() == null || req.branches().size() < 2) {
            throw new SqlEngineException("집합 연산은 SELECT가 둘 이상이어야 합니다");
        }
        SqlEngine engine = WithPrefixEngine.of(manager.current(), req.with());
        String whole = FromChain.checkedSubquery(req.whole());
        String wholeSrc = "(" + whole + "\n) \"SQLP_W\"";
        int resultRows = req.resultRows() == null ? RESULT_ROWS : Math.max(1, Math.min(req.resultRows(), SampleService.MAX_SUBQUERY_ROWS));
        SampleService.Whole w = SampleService.whole(engine, whole, resultRows);
        List<String> wcols = w.result().columns();
        // 같은 이름의 컬럼이 있어 감쌀 수 없으면, 가지의 행이 결과에 있는지는 결과 앞쪽 행과 견주어 정한다.
        List<List<Object>> resultForMembership = null;

        List<Branch> branches = new ArrayList<>();
        for (String sql : req.branches()) {
            String checked = FromChain.checkedSubquery(sql);
            String src = "(" + checked + "\n) \"SQLP_B\"";
            List<String> bcols;
            boolean wrappable = true;
            try {
                bcols = engine.execute("SELECT \"SQLP_B\".* FROM " + src, 1, SampleService.TIMEOUT_SECONDS).columns();
            } catch (dev.sqlvisual.engine.SqlTimeoutException e) {
                throw e;
            } catch (SqlEngineException e) {
                bcols = engine.execute(checked, 1, SampleService.TIMEOUT_SECONDS).columns();
                wrappable = false;
            }
            if (bcols.size() != wcols.size()) {
                throw new SqlEngineException("SELECT마다 컬럼 수가 같아야 합니다 (" + bcols.size() + "개와 " + wcols.size() + "개)");
            }
            if (!wrappable || duplicated(wcols) || duplicated(bcols)) {
                if (resultForMembership == null) {
                    resultForMembership = engine.execute(whole, SampleService.COUNT_CAP, SampleService.TIMEOUT_SECONDS).rows();
                }
                branches.add(compared(engine, checked, bcols, resultForMembership));
                continue;
            }
            List<String> same = new ArrayList<>();
            for (int i = 0; i < bcols.size(); i++) {
                String wc = "\"SQLP_W\"." + JdbcEngine.quote(wcols.get(i));
                String b = "\"SQLP_B\"." + JdbcEngine.quote(bcols.get(i));
                same.add("(" + wc + " = " + b + " OR (" + wc + " IS NULL AND " + b + " IS NULL))");
            }
            String in = "CASE WHEN EXISTS (SELECT 1 FROM " + wholeSrc + " WHERE " + String.join(" AND ", same)
                    + ") THEN 1 ELSE 0 END AS \"SQLP_IN\"";
            QueryResult r;
            try {
                r = engine.execute("SELECT \"SQLP_B\".*, " + in + " FROM " + src, BRANCH_ROWS, SampleService.TIMEOUT_SECONDS);
            } catch (dev.sqlvisual.engine.SqlTimeoutException e) {
                throw e;
            } catch (SqlEngineException e) {
                // 가지와 결과의 타입이 달라 DB가 견주지 못하면(DuckDB: 글자 UNION 날짜) 결과 행과 직접 견준다.
                if (resultForMembership == null) {
                    resultForMembership = engine.execute(whole, SampleService.COUNT_CAP, SampleService.TIMEOUT_SECONDS).rows();
                }
                branches.add(compared(engine, checked, bcols, resultForMembership));
                continue;
            }
            List<List<Object>> rows = new ArrayList<>();
            List<Boolean> inResult = new ArrayList<>();
            for (List<Object> row : r.rows()) {
                rows.add(row.subList(0, row.size() - 1));
                inResult.add(((Number) row.get(row.size() - 1)).intValue() == 1);
            }
            branches.add(new Branch(bcols, rows, inResult, count(engine, src)));
        }
        return new SetOpSample(branches, wcols, w.result().rows(), w.total());
    }

    /** 가지의 앞쪽 행이 결과 행에 있는지 서버에서 견준다 */
    private static Branch compared(SqlEngine engine, String checked, List<String> bcols, List<List<Object>> result) {
        QueryResult r = engine.execute(checked, BRANCH_ROWS, SampleService.TIMEOUT_SECONDS);
        List<Boolean> inResult = new ArrayList<>();
        for (List<Object> row : r.rows()) {
            inResult.add(contains(result, row));
        }
        return new Branch(bcols, r.rows(), inResult, SampleService.countRows(engine, checked, bcols.size()));
    }

    private static boolean duplicated(List<String> names) {
        return names.stream().map(n -> n.toUpperCase(java.util.Locale.ROOT)).distinct().count() < names.size();
    }

    /** 값이 같은 행이 있는지(숫자는 형식이 달라도 값으로, NULL은 NULL끼리 같게 본다) */
    private static boolean contains(List<List<Object>> rows, List<Object> row) {
        for (List<Object> r : rows) {
            if (r.size() != row.size()) {
                continue;
            }
            boolean same = true;
            for (int i = 0; i < r.size() && same; i++) {
                Object a = r.get(i);
                Object b = row.get(i);
                // 숫자는 값으로, 나머지는 같은 값이거나 글자로 바꿔 같으면(결과 열이 글자로 바뀐 날짜 등) 같다고 본다.
                same = a == null ? b == null
                        : b != null && (a instanceof Number x && b instanceof Number y
                        ? new java.math.BigDecimal(x.toString()).compareTo(new java.math.BigDecimal(y.toString())) == 0
                        : a.equals(b) || a.toString().equals(b.toString()));
            }
            if (same) {
                return true;
            }
        }
        return false;
    }

    private static long count(SqlEngine engine, String source) {
        return ((Number) engine.execute("SELECT COUNT(*) FROM " + source, 1, SampleService.TIMEOUT_SECONDS)
                .rows().get(0).get(0)).longValue();
    }
}
