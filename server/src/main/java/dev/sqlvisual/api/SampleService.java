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

    public record TableSample(String table, List<String> columns, List<List<Object>> rows) {
    }

    public record Side(String table, List<String> columns) {
    }

    public record Pair(List<Object> left, List<Object> right) {
    }

    public record JoinSample(Side left, Side right, List<Pair> matched,
                             List<List<Object>> leftOnly, List<List<Object>> rightOnly) {
    }

    private final EngineManager manager;

    public SampleService(EngineManager manager) {
        this.manager = manager;
    }

    public TableSample table(String name) {
        SqlEngine engine = manager.current();
        TableInfo t = findTable(engine.listTables(), name);
        QueryResult r = run(engine, "SELECT * FROM " + JdbcEngine.quote(t.name()), ROWS);
        return new TableSample(t.name(), r.columns(), r.rows());
    }

    /**
     * 짝 있는 행과 없는 행이 섞이도록 고른다.
     * 왼쪽에서 짝 없는 행 최대 2행, 남은 자리(5행까지)는 실제 INNER JOIN 결과,
     * 오른쪽에서 짝 없는 행 최대 2행.
     * 인덱스 없는 큰 테이블(가져온 CSV)에서도 빠르도록 후보는 앞쪽 CANDIDATES행으로 한정한다.
     * 짝 여부는 상대 테이블 전체와 비교하므로 보여 주는 짝·짝 없음은 실제와 같다.
     */
    public JoinSample join(String leftName, String rightName, String leftColumn, String rightColumn) {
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

        QueryResult leftOnly = run(engine, "SELECT l.* FROM " + leftHead + " l WHERE NOT EXISTS (SELECT 1 FROM " + rt
                + " r WHERE r." + rc + " = l." + lc + ")", UNMATCHED);
        QueryResult rightOnly = run(engine, "SELECT r.* FROM " + rightHead + " r WHERE NOT EXISTS (SELECT 1 FROM " + lt
                + " l WHERE l." + lc + " = r." + rc + ")", UNMATCHED);
        int room = ROWS - leftOnly.rows().size();
        QueryResult pairs = run(engine, "SELECT l.*, r.* FROM " + leftHead + " l INNER JOIN " + rt + " r ON l." + lc
                + " = r." + rc, room);

        int split = leftOnly.columns().size();
        List<Pair> matched = new ArrayList<>();
        for (List<Object> row : pairs.rows()) {
            matched.add(new Pair(row.subList(0, split), row.subList(split, row.size())));
        }
        return new JoinSample(new Side(left.name(), leftOnly.columns()), new Side(right.name(), rightOnly.columns()),
                matched, leftOnly.rows(), rightOnly.rows());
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
