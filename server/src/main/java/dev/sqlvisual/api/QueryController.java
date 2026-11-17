package dev.sqlvisual.api;

import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** SQL 실행. 결과는 최대 1,000행. */
@RestController
public class QueryController {

    static final int MAX_ROWS = 1000;

    public record QueryRequest(String sql) {
    }

    private final EngineManager manager;

    public QueryController(EngineManager manager) {
        this.manager = manager;
    }

    @PostMapping("/api/query")
    public QueryResult query(@RequestBody QueryRequest request) {
        if (request == null || request.sql() == null || request.sql().isBlank()) {
            throw new SqlEngineException("실행할 SQL이 없습니다");
        }
        return manager.current().execute(request.sql(), MAX_ROWS);
    }
}
