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
        String wholeSrc = "(" + FromChain.checkedSubquery(req.whole()) + "\n) \"SQLP_W\"";
        int resultRows = req.resultRows() == null ? RESULT_ROWS : Math.max(1, Math.min(req.resultRows(), SampleService.MAX_SUBQUERY_ROWS));
        QueryResult result = engine.execute("SELECT \"SQLP_W\".* FROM " + wholeSrc, resultRows, SampleService.TIMEOUT_SECONDS);
        long total = count(engine, wholeSrc);
        List<String> wcols = result.columns();

        List<Branch> branches = new ArrayList<>();
        for (String sql : req.branches()) {
            String src = "(" + FromChain.checkedSubquery(sql) + "\n) \"SQLP_B\"";
            List<String> bcols = engine.execute("SELECT \"SQLP_B\".* FROM " + src, 1, SampleService.TIMEOUT_SECONDS).columns();
            if (bcols.size() != wcols.size()) {
                throw new SqlEngineException("SELECT마다 컬럼 수가 같아야 합니다 (" + bcols.size() + "개와 " + wcols.size() + "개)");
            }
            List<String> same = new ArrayList<>();
            for (int i = 0; i < bcols.size(); i++) {
                String w = "\"SQLP_W\"." + JdbcEngine.quote(wcols.get(i));
                String b = "\"SQLP_B\"." + JdbcEngine.quote(bcols.get(i));
                same.add("(" + w + " = " + b + " OR (" + w + " IS NULL AND " + b + " IS NULL))");
            }
            String in = "CASE WHEN EXISTS (SELECT 1 FROM " + wholeSrc + " WHERE " + String.join(" AND ", same)
                    + ") THEN 1 ELSE 0 END AS \"SQLP_IN\"";
            QueryResult r = engine.execute("SELECT \"SQLP_B\".*, " + in + " FROM " + src, BRANCH_ROWS,
                    SampleService.TIMEOUT_SECONDS);
            List<List<Object>> rows = new ArrayList<>();
            List<Boolean> inResult = new ArrayList<>();
            for (List<Object> row : r.rows()) {
                rows.add(row.subList(0, row.size() - 1));
                inResult.add(((Number) row.get(row.size() - 1)).intValue() == 1);
            }
            branches.add(new Branch(bcols, rows, inResult, count(engine, src)));
        }
        return new SetOpSample(branches, wcols, result.rows(), total);
    }

    private static long count(SqlEngine engine, String source) {
        return ((Number) engine.execute("SELECT COUNT(*) FROM " + source, 1, SampleService.TIMEOUT_SECONDS)
                .rows().get(0).get(0)).longValue();
    }
}
