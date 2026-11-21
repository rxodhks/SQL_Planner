package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

/**
 * 분석 함수(OVER)를 보여 줄 재료. SELECT 식은 FROM·WHERE의 전체 결과에서 DB가 계산한다
 * (대표 행 몇 개로 계산하면 ROW_NUMBER나 SUM … OVER가 달라진다).
 * 같은 파티션끼리 붙어 보이도록 PARTITION BY 값, 그다음 창의 ORDER BY 순서로 세운 앞쪽 ROWS행을 돌려준다.
 */
@Service
public class WindowService {

    static final int ROWS = 12;

    public record WindowRequest(String with, String left, String leftSubquery, List<FromChain.Item> prior, String right,
                                String rightSubquery, String on, Boolean cross, String leftColumn, String rightColumn,
                                String joinKind, String leftAlias, String rightAlias, String where, List<String> select,
                                List<String> partitionBy, List<SampleService.OrderItem> windowOrder) {
    }

    /** partition: 그 행의 PARTITION BY 값 */
    public record WindowRow(List<Object> values, List<Object> partition) {
    }

    /** total: 전체 행 수, partitions: 파티션 수 */
    public record WindowSample(long total, long partitions, List<WindowRow> rows) {
    }

    private final EngineManager manager;

    public WindowService(EngineManager manager) {
        this.manager = manager;
    }

    public WindowSample window(WindowRequest req) {
        if (req.select() == null || req.select().isEmpty()) {
            throw new SqlEngineException("SELECT 식이 필요합니다");
        }
        List<String> partition = req.partitionBy() == null ? List.of() : req.partitionBy();
        List<SampleService.OrderItem> order = req.windowOrder() == null ? List.of() : req.windowOrder();
        for (String p : partition) {
            if (p == null || p.isBlank()) {
                throw new SqlEngineException("PARTITION BY 식이 비어 있습니다");
            }
            WhereGuard.check(p);
        }
        boolean judged = req.where() != null && !req.where().isBlank();
        if (judged) {
            WhereGuard.check(req.where());
        }
        SqlEngine engine = WithPrefixEngine.of(manager.current(), req.with());
        List<FromChain.Part> parts = FromChain.whole(engine.listTables(), req.left(), req.leftSubquery(), req.leftAlias(),
                req.prior(), req.right(), req.rightSubquery(), req.rightAlias(), req.joinKind(), req.on(), req.cross(),
                req.leftColumn(), req.rightColumn());
        String from = FromChain.from(engine, parts, 0) + (judged ? " WHERE (" + req.where() + "\n)" : "");

        List<String> cols = new ArrayList<>();
        cols.add(SampleService.valueColumns(req.select()));
        for (int i = 0; i < partition.size(); i++) {
            cols.add("(" + partition.get(i) + "\n) AS \"SQLP_P" + (i + 1) + "\"");
        }
        if (!order.isEmpty()) {
            cols.add(SampleService.keyColumns(order));
        }
        List<String> sortBy = new ArrayList<>();
        for (int i = 0; i < partition.size(); i++) {
            sortBy.add("\"SQLP_V\".\"SQLP_P" + (i + 1) + "\"");
        }
        if (!order.isEmpty()) {
            sortBy.add(SampleService.orderClause(order, "\"SQLP_V\"."));
        }
        String inner = "(SELECT " + String.join(", ", cols) + " FROM " + from + ") \"SQLP_V\"";
        QueryResult r = engine.execute("SELECT \"SQLP_V\".* FROM " + inner
                + (sortBy.isEmpty() ? "" : " ORDER BY " + String.join(", ", sortBy)), ROWS, SampleService.TIMEOUT_SECONDS);
        int n = req.select().size();
        List<WindowRow> rows = new ArrayList<>();
        for (List<Object> row : r.rows()) {
            rows.add(new WindowRow(row.subList(0, n), row.subList(n, n + partition.size())));
        }
        long total = number(engine.execute("SELECT COUNT(*) FROM " + from, 1, SampleService.TIMEOUT_SECONDS));
        long partitions = 1;
        if (!partition.isEmpty()) {
            List<String> keys = new ArrayList<>();
            for (int i = 0; i < partition.size(); i++) {
                keys.add("(" + partition.get(i) + "\n) AS \"SQLP_P" + (i + 1) + "\"");
            }
            partitions = number(engine.execute("SELECT COUNT(*) FROM (SELECT DISTINCT " + String.join(", ", keys) + " FROM "
                    + from + ") \"SQLP_D\"", 1, SampleService.TIMEOUT_SECONDS));
        }
        return new WindowSample(total, partitions, rows);
    }

    private static long number(QueryResult r) {
        return ((Number) r.rows().get(0).get(0)).longValue();
    }
}
