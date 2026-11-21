package dev.sqlvisual.api;

import dev.sqlvisual.engine.CompileError;
import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.PageRead;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * SQL 실행. 결과는 한 페이지에 최대 1,000행.
 * 더 많은 행을 돌려주는 읽기 전용 조회에는 pageId를 붙여, 다음 페이지와 전체 행 수를 따로 물을 수 있게 한다.
 */
@RestController
public class QueryController {

    static final int MAX_ROWS = 1000;
    /** 전체 행 수를 세는 시간 제한(초) */
    static final int COUNT_TIMEOUT_SECONDS = 60;
    static final String STALE = "결과가 바뀌었습니다. 쿼리를 다시 실행하세요";

    public record QueryRequest(String sql) {
    }

    /** QueryResult에 pageId(페이지를 나눠 읽을 수 있으면)를 더한 응답 */
    public record QueryResponse(List<String> columns, List<List<Object>> rows, boolean truncated, Integer updateCount,
                                long elapsedMs, List<String> output, List<CompileError> compileErrors, String pageId) {
        static QueryResponse of(QueryResult r, String pageId) {
            return new QueryResponse(r.columns(), r.rows(), r.truncated(), r.updateCount(), r.elapsedMs(), r.output(),
                    r.compileErrors(), pageId);
        }
    }

    public record PageRequest(String id, Integer page) {
    }

    public record PageResponse(List<String> columns, List<List<Object>> rows, int page, boolean hasMore) {
    }

    public record CountRequest(String id) {
    }

    public record CountResponse(long total) {
    }

    /** 마지막으로 페이지를 나눈 결과. 새 결과가 생기면 바뀐다. */
    private record Paged(String id, SqlEngine engine, String sql) {
    }

    private final EngineManager manager;
    private volatile Paged paged;

    public QueryController(EngineManager manager) {
        this.manager = manager;
    }

    @PostMapping("/api/query")
    public QueryResponse query(@RequestBody QueryRequest request) {
        if (request == null || request.sql() == null || request.sql().isBlank()) {
            throw new SqlEngineException("실행할 SQL이 없습니다");
        }
        SqlEngine engine = manager.current();
        QueryResult r = engine.execute(request.sql(), MAX_ROWS);
        String sql = readOnlyQuery(request.sql());
        if (r.truncated() && sql != null) {
            Paged p = new Paged(UUID.randomUUID().toString(), engine, sql);
            paged = p;
            return QueryResponse.of(r, p.id());
        }
        return QueryResponse.of(r, null);
    }

    @PostMapping("/api/query/page")
    public PageResponse page(@RequestBody PageRequest request) {
        Paged p = current(request == null ? null : request.id());
        int page = request.page() == null ? 0 : request.page();
        if (page < 0) {
            throw new SqlEngineException("페이지 번호가 올바르지 않습니다");
        }
        PageRead read = p.engine().readPage(p.sql(), page, MAX_ROWS);
        return new PageResponse(read.columns(), read.rows(), page, read.hasMore());
    }

    @PostMapping("/api/query/count")
    public CountResponse count(@RequestBody CountRequest request) {
        Paged p = current(request == null ? null : request.id());
        QueryResult r = p.engine().execute("SELECT COUNT(*) FROM (\n" + p.sql() + "\n) \"SQLP_COUNT\"", 1, COUNT_TIMEOUT_SECONDS);
        return new CountResponse(((Number) r.rows().get(0).get(0)).longValue());
    }

    private Paged current(String id) {
        Paged p = paged;
        if (p == null || id == null || !p.id().equals(id) || p.engine() != manager.current() || !p.engine().isConnected()) {
            throw new SqlEngineException(STALE);
        }
        return p;
    }

    /**
     * 다시 실행해도 데이터가 바뀌지 않는 조회면 끝의 세미콜론을 뗀 문장, 아니면 null.
     * 페이지를 읽거나 행 수를 셀 때 다시 실행하므로, 데이터를 바꿀 수 있는 단어가 있으면 나누지 않는다.
     */
    static String readOnlyQuery(String sql) {
        String text = sql.strip().replaceAll(";\\s*$", "").strip();
        try {
            return FromChain.checkedSubquery(text);
        } catch (SqlEngineException e) {
            return null;
        }
    }
}
