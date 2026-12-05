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

    /** params: ?자리에 순서대로 넘길 바인드 값(없으면 글 그대로 실행) */
    public record QueryRequest(String sql, List<dev.sqlvisual.engine.BindParam> params) {
    }

    /** QueryResult에 pageId(페이지를 나눠 읽을 수 있으면)를 더한 응답 */
    public record QueryResponse(List<String> columns, List<List<Object>> rows, boolean truncated, Integer updateCount,
                                long elapsedMs, List<String> output, List<CompileError> compileErrors, String pageId,
                                boolean canvasCommittedOnly, List<Object> binds) {
        /** canvasCommittedOnly: 이 문장을 실행한 뒤 변화 칸이 커밋된 데이터만 보는지(DuckDB에서 커밋하지 않은 변경이 있을 때) */
        static QueryResponse of(QueryResult r, String pageId, boolean canvasCommittedOnly) {
            return new QueryResponse(r.columns(), r.rows(), r.truncated(), r.updateCount(), r.elapsedMs(), r.output(),
                    r.compileErrors(), pageId, canvasCommittedOnly, r.binds());
        }
    }

    public record PageRequest(String id, Integer page) {
    }

    public record PageResponse(List<String> columns, List<List<Object>> rows, int page, boolean hasMore) {
    }

    public record CountRequest(String id) {
    }

    /** 되돌리며 미리보기: sql을 실제로 실행한 뒤 되돌린다. tables는 바뀐 행을 비교할 테이블. */
    public record RehearseRequest(String sql, List<String> tables) {
    }

    /** 바뀐 행을 비교할 최대 행 수(넘으면 행 수만 비교) */
    static final int REHEARSE_CAP = 50_000;
    /** 실행하면 자동으로 커밋되거나 직접 커밋해 되돌릴 수 없는 것 */
    private static final java.util.regex.Pattern IRREVERSIBLE = java.util.regex.Pattern.compile(
            "\\b(CREATE|ALTER|DROP|TRUNCATE|RENAME|GRANT|REVOKE|COMMIT|ROLLBACK|SAVEPOINT|IMMEDIATE|DBMS_SQL|AUTONOMOUS_TRANSACTION|PURGE|FLASHBACK)\\b",
            java.util.regex.Pattern.CASE_INSENSITIVE);
    private static final java.util.regex.Pattern CHANGES = java.util.regex.Pattern.compile(
            "^\\s*(INSERT|UPDATE|DELETE|MERGE|BEGIN|DECLARE|CALL|EXEC|EXECUTE)\\b", java.util.regex.Pattern.CASE_INSENSITIVE);

    public record CountResponse(long total) {
    }

    /** 마지막으로 페이지를 나눈 결과. 새 결과가 생기면 바뀐다. */
    private record Paged(String id, SqlEngine engine, String sql, List<dev.sqlvisual.engine.BindParam> params) {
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
        List<dev.sqlvisual.engine.BindParam> params = request.params() == null ? List.of() : request.params();
        QueryResult r = params.isEmpty() ? engine.execute(request.sql(), MAX_ROWS) : engine.execute(request.sql(), MAX_ROWS, params);
        // out으로 값을 돌려받는 PL/SQL은 다시 읽을 결과가 아니다
        String sql = params.stream().anyMatch(dev.sqlvisual.engine.BindParam::out) ? null : readOnlyQuery(request.sql());
        if (r.truncated() && sql != null) {
            Paged p = new Paged(UUID.randomUUID().toString(), engine, sql, params);
            paged = p;
            return QueryResponse.of(r, p.id(), engine.samplesSeeCommittedOnly());
        }
        return QueryResponse.of(r, null, engine.samplesSeeCommittedOnly());
    }

    @PostMapping("/api/query/page")
    public PageResponse page(@RequestBody PageRequest request) {
        Paged p = current(request == null ? null : request.id());
        int page = request.page() == null ? 0 : request.page();
        if (page < 0) {
            throw new SqlEngineException("페이지 번호가 올바르지 않습니다");
        }
        PageRead read = p.params().isEmpty() ? p.engine().readPage(p.sql(), page, MAX_ROWS) : p.engine().readPage(p.sql(), page, MAX_ROWS, p.params());
        return new PageResponse(read.columns(), read.rows(), page, read.hasMore());
    }

    @PostMapping("/api/query/count")
    public CountResponse count(@RequestBody CountRequest request) {
        Paged p = current(request == null ? null : request.id());
        // 바깥을 감싸도 ?자리의 순서는 그대로다
        String count = "SELECT COUNT(*) FROM (\n" + p.sql() + "\n) \"SQLP_COUNT\"";
        QueryResult r = p.params().isEmpty() ? p.engine().executeOwn(count, 1, COUNT_TIMEOUT_SECONDS)
                : p.engine().executeOwn(count, 1, COUNT_TIMEOUT_SECONDS, p.params());
        return new CountResponse(((Number) r.rows().get(0).get(0)).longValue());
    }

    @PostMapping("/api/preview/rehearse")
    public dev.sqlvisual.engine.Rehearsal rehearse(@RequestBody RehearseRequest request) {
        if (request == null || request.sql() == null || request.sql().isBlank()) {
            throw new SqlEngineException("실행할 SQL이 없습니다");
        }
        String code = WhereGuard.codeOnly(request.sql());
        if (!CHANGES.matcher(code).find()) {
            throw new SqlEngineException("되돌리며 미리보기는 INSERT·UPDATE·DELETE·MERGE와 PL/SQL 블록·프로시저 호출에만 씁니다");
        }
        java.util.regex.Matcher m = IRREVERSIBLE.matcher(code);
        if (m.find()) {
            throw new SqlEngineException("자동으로 커밋되거나 직접 커밋해 되돌릴 수 없는 부분(" + m.group(1).toUpperCase(java.util.Locale.ROOT)
                    + ")이 있어 되돌리며 미리보기를 하지 않습니다");
        }
        String sql = request.sql().strip();
        if (!code.strip().toUpperCase(java.util.Locale.ROOT).matches("^(BEGIN|DECLARE)\\b[\\s\\S]*")) {
            sql = sql.replaceAll(";\\s*$", "");
        }
        return manager.current().rehearse(sql, request.tables() == null ? List.of() : request.tables(), REHEARSE_CAP);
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
