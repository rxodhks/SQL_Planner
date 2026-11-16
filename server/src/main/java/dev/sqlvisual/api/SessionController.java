package dev.sqlvisual.api;

import dev.sqlvisual.engine.ConnectionInfo;
import dev.sqlvisual.engine.SqlEngine;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/** 접속, 해제, 상태 확인, 커밋, 롤백. */
@RestController
@RequestMapping("/api/session")
public class SessionController {

    static final String ENGINE_NAME = "ORACLE";

    private final SqlEngine engine;
    private volatile String label;

    public SessionController(SqlEngine engine) {
        this.engine = engine;
    }

    @PostMapping("/connect")
    public Map<String, Object> connect(@RequestBody ConnectionInfo info) {
        engine.connect(info);
        label = "%s@%s:%d/%s".formatted(info.username(), info.host(), info.port(), info.serviceName());
        return state();
    }

    @PostMapping("/disconnect")
    public Map<String, Object> disconnect() {
        engine.disconnect();
        label = null;
        return Map.of("connected", false);
    }

    @GetMapping
    public Map<String, Object> session() {
        if (!engine.isConnected() || label == null) {
            return Map.of("connected", false);
        }
        return state();
    }

    @PostMapping("/commit")
    public Map<String, Object> commit() {
        engine.commit();
        return Map.of("ok", true);
    }

    @PostMapping("/rollback")
    public Map<String, Object> rollback() {
        engine.rollback();
        return Map.of("ok", true);
    }

    private Map<String, Object> state() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("connected", true);
        m.put("engine", ENGINE_NAME);
        m.put("label", label);
        return m;
    }
}
