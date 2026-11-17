package dev.sqlvisual.api;

import dev.sqlvisual.engine.Relation;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/** 관계 목록, 직접 추가, 지우기. */
@RestController
@RequestMapping("/api/relations")
public class RelationController {

    public record AddRequest(Relation.Endpoint from, Relation.Endpoint to) {
    }

    private final RelationService service;

    public RelationController(RelationService service) {
        this.service = service;
    }

    @GetMapping
    public List<Relation> list() {
        return service.list();
    }

    @PostMapping
    public Relation add(@RequestBody AddRequest request) {
        return service.add(request.from(), request.to());
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> remove(@PathVariable String id) {
        service.remove(id);
        return Map.of("ok", true);
    }
}
