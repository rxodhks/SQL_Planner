package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.TableInfo;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** 현재 엔진의 테이블 목록. */
@RestController
public class TableController {

    private final EngineManager manager;

    public TableController(EngineManager manager) {
        this.manager = manager;
    }

    @GetMapping("/api/tables")
    public List<TableInfo> tables() {
        return manager.current().listTables();
    }
}
