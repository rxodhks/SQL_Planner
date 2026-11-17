package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** 타이핑 중 캔버스용 대표 행. 실행 결과와 별개로, 행 수와 시간에 제한을 둔다. */
@RestController
public class SampleController {

    /** where·alias는 선택. where가 있으면 행마다 통과 여부(keep)를 함께 준다. */
    public record TableRequest(String table, String where, String alias) {
    }

    public record JoinRequest(String left, String right, String leftColumn, String rightColumn,
                              String where, String leftAlias, String rightAlias) {
    }

    private final SampleService service;

    public SampleController(SampleService service) {
        this.service = service;
    }

    @PostMapping("/api/sample/table")
    public SampleService.TableSample table(@RequestBody TableRequest request) {
        return service.table(request.table(), request.where(), request.alias());
    }

    @PostMapping("/api/sample/join")
    public SampleService.JoinSample join(@RequestBody JoinRequest request) {
        return service.join(request.left(), request.right(), request.leftColumn(), request.rightColumn(),
                request.where(), request.leftAlias(), request.rightAlias());
    }
}
