package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** 결과의 한 행이 어느 테이블의 어느 행에서 왔는지(조회만 한다). */
@RestController
public class TraceController {

    private final TraceService service;

    public TraceController(TraceService service) {
        this.service = service;
    }

    @PostMapping("/api/trace")
    public TraceService.Trace trace(@RequestBody TraceService.Request request) {
        return service.trace(request);
    }
}
