package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;

/**
 * 행 추적: 결과의 한 행이 어느 테이블의 어느 행에서 왔는지 찾는다.
 * 같은 FROM·JOIN·WHERE로, 결과를 알아보는 컬럼(columns)과 모든 테이블의 모든 컬럼을 한 줄에 담아 DB에게 묻는다.
 * 짝 맞추기(조인), 짝 없는 쪽을 NULL로 채우는 것, 값 계산은 모두 DB가 하고, 어느 줄이 눌린 행인지는 화면이
 * 돌려받은 값끼리 비교해 고른다. 조회로만 묻고, 식은 WHERE와 같은 검사를 거친다.
 */
@Service
public class TraceService {

    /** 한 번에 가져오는 최대 줄 수. 넘으면 truncated */
    static final int ROWS = 500;
    /** 눌러서 묻는 것이라 입력 중 계산보다 오래 기다린다 */
    static final int TIMEOUT_SECONDS = 10;

    public record Request(String with, String table, String subquery, String alias, List<FromChain.Item> joins,
                          String where, List<String> columns, String order) {
    }

    /** name은 테이블(또는 인라인 뷰) 이름, call은 식에서 부르는 이름, columns는 이 테이블이 줄에 내놓는 컬럼 */
    public record Part(String name, String call, List<String> columns) {
    }

    /**
     * keys: 줄 앞쪽의 결과 컬럼 수. 한 줄은 [결과 컬럼 keys개, 첫 테이블 컬럼…, 둘째 테이블 컬럼…] 순서다.
     */
    public record Trace(int keys, List<Part> parts, List<List<Object>> rows, boolean truncated) {
    }

    private final EngineManager manager;

    public TraceService(EngineManager manager) {
        this.manager = manager;
    }

    public Trace trace(Request req) {
        SqlEngine engine = WithPrefixEngine.of(manager.current(), req.with());
        boolean derived = req.subquery() != null && !req.subquery().isBlank();
        List<TableInfo> tables = engine.listTables();
        List<FromChain.Part> parts = FromChain.parts(derived ? List.of() : tables, req.table(), req.subquery(), req.alias(),
                req.joins());
        List<String> columns = req.columns() == null ? List.of() : req.columns();
        for (String c : columns) {
            WhereGuard.check(c);
        }
        boolean filtered = req.where() != null && !req.where().isBlank();
        if (filtered) {
            WhereGuard.check(req.where());
        }
        boolean ordered = req.order() != null && !req.order().isBlank();
        if (ordered) {
            WhereGuard.check(req.order());
        }
        String from = FromChain.from(engine, parts, 0);

        // 테이블마다 컬럼 이름을 DB에게 묻는다(인라인 뷰·USING 같은 것도 DB가 정한 대로)
        List<Part> described = new ArrayList<>();
        for (FromChain.Part p : parts) {
            QueryResult shape = engine.execute("SELECT " + p.alias() + ".* FROM " + from + "\nWHERE 1=0", 1, TIMEOUT_SECONDS);
            described.add(new Part(p.name(), call(p), shape.columns()));
        }

        List<String> select = new ArrayList<>(columns);
        select.add(FromChain.all(parts));
        String sql = "SELECT " + String.join(", ", select) + "\nFROM " + from
                + (filtered ? "\nWHERE (" + req.where() + "\n)" : "")
                + (ordered ? "\nORDER BY " + req.order() : "");
        QueryResult r = engine.execute(sql, ROWS + 1, TIMEOUT_SECONDS);
        boolean truncated = r.rows().size() > ROWS || r.truncated();
        List<List<Object>> rows = truncated && r.rows().size() > ROWS ? r.rows().subList(0, ROWS) : r.rows();
        return new Trace(columns.size(), described, rows, truncated);
    }

    /** 식에서 부르는 이름: 별칭이 있으면 따옴표를 뺀 별칭, 없으면 테이블 이름 */
    private static String call(FromChain.Part p) {
        String alias = p.alias();
        if (alias.equals(p.source())) {
            return p.name();
        }
        return alias.length() > 1 && alias.startsWith("\"") && alias.endsWith("\"") ? alias.substring(1, alias.length() - 1) : alias;
    }
}
