package dev.sqlvisual.api;

import dev.sqlvisual.engine.ConnectRequest;
import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/** 엔진 연결, 해제, 상태 확인, 커밋, 롤백. */
@RestController
@RequestMapping("/api/session")
public class SessionController {

    private final EngineManager manager;

    public SessionController(EngineManager manager) {
        this.manager = manager;
    }

    @PostMapping("/connect")
    public Map<String, Object> connect(@RequestBody ConnectRequest request) {
        if (request == null || request.engine() == null) {
            throw new SqlEngineException("엔진을 선택하세요");
        }
        manager.connect(request);
        return state();
    }

    @PostMapping("/disconnect")
    public Map<String, Object> disconnect() {
        manager.disconnect();
        return Map.of("connected", false);
    }

    @GetMapping
    public Map<String, Object> session() {
        return state();
    }

    @PostMapping("/commit")
    public Map<String, Object> commit() {
        manager.current().commit();
        return Map.of("ok", true);
    }

    @PostMapping("/rollback")
    public Map<String, Object> rollback() {
        manager.current().rollback();
        return Map.of("ok", true);
    }

    private Map<String, Object> state() {
        SqlEngine engine = manager.current();
        if (!engine.isConnected()) {
            return Map.of("connected", false);
        }
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("connected", true);
        m.put("engine", engine.kind().name());
        m.put("engineLabel", engine.kind().label());
        m.put("label", manager.label());
        // 변화 칸이 지금 커밋된 데이터만 보는지(DuckDB에서 커밋하지 않은 변경이 있을 때)
        m.put("canvasCommittedOnly", engine.samplesSeeCommittedOnly());
        return m;
    }
}
