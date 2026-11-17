package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** 타이핑 중 캔버스용 대표 행. 실행 결과와 별개로, 행 수와 시간에 제한을 둔다. */
@RestController
public class SampleController {

    public record TableRequest(String table) {
    }

    public record JoinRequest(String left, String right, String leftColumn, String rightColumn) {
    }

    private final SampleService service;

    public SampleController(SampleService service) {
        this.service = service;
    }

    @PostMapping("/api/sample/table")
    public SampleService.TableSample table(@RequestBody TableRequest request) {
        return service.table(request.table());
    }

    @PostMapping("/api/sample/join")
    public SampleService.JoinSample join(@RequestBody JoinRequest request) {
        return service.join(request.left(), request.right(), request.leftColumn(), request.rightColumn());
    }
}
