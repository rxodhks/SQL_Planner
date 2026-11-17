package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.Map;

/** CSV 미리보기, 가져오기, 취소. */
@RestController
@RequestMapping("/api/import")
public class ImportController {

    private final ImportService service;
    private final EngineManager manager;

    public ImportController(ImportService service, EngineManager manager) {
        this.service = service;
        this.manager = manager;
    }

    @PostMapping("/preview")
    public ImportService.Preview preview(@RequestParam("file") MultipartFile file) {
        return service.preview(file);
    }

    @PostMapping("/{id}")
    public ImportService.ImportResult importInto(@PathVariable String id,
                                                 @RequestBody ImportService.ImportRequest request) {
        return service.importInto(id, request, manager.current());
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> cancel(@PathVariable String id) {
        service.cancel(id);
        return Map.of("ok", true);
    }
}
