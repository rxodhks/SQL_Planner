package dev.sqlvisual.api;

import dev.sqlvisual.engine.Plan;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** 실행 계획(실행하지 않는다) */
@RestController
public class ExplainController {

    public record ExplainRequest(String sql) {
    }

    private final ExplainService service;

    public ExplainController(ExplainService service) {
        this.service = service;
    }

    @PostMapping("/api/explain")
    public Plan explain(@RequestBody ExplainRequest request) {
        return service.explain(request.sql());
    }
}
