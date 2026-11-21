package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** 타이핑 중 캔버스용 대표 행. 실행 결과와 별개로, 행 수와 시간에 제한을 둔다. */
@RestController
public class SampleController {

    /** where·alias·orderBy는 선택. where가 있으면 통과 여부(keep), orderBy가 있으면 순위(rank)를 함께 준다. */
    /** select는 선택. 있으면 행마다 SELECT 식의 값(values)을 함께 준다. */
    public record TableRequest(String table, String where, String alias, List<SampleService.OrderItem> orderBy,
                               List<String> select) {
    }

    public record JoinRequest(String left, String right, String leftColumn, String rightColumn,
                              String where, String leftAlias, String rightAlias,
                              List<SampleService.OrderItem> orderBy, List<String> select) {
    }

    private final SampleService service;
    private final GroupService groups;
    private final DmlPreviewService dml;
    private final LimitService limits;

    public SampleController(SampleService service, GroupService groups, DmlPreviewService dml, LimitService limits) {
        this.service = service;
        this.groups = groups;
        this.dml = dml;
        this.limits = limits;
    }

    /** 행 개수 제한(FETCH·LIMIT·ROWNUM): 실제 결과 순서에서 잘리는 곳 근처의 행. */
    @PostMapping("/api/sample/limit")
    public LimitService.LimitSample limit(@RequestBody LimitService.LimitRequest request) {
        return limits.limit(request);
    }

    /** INSERT·UPDATE·DELETE로 바뀔 행 미리보기. 데이터는 바뀌지 않는다. */
    @PostMapping("/api/preview/dml")
    public DmlPreviewService.DmlPreview previewDml(@RequestBody DmlPreviewService.DmlRequest request) {
        return dml.preview(request);
    }

    /** GROUP BY: 그룹 결과(전체 데이터로 계산)와 그룹마다 대표 행. */
    @PostMapping("/api/sample/group")
    public GroupService.GroupSample group(@RequestBody GroupService.GroupRequest request) {
        return groups.group(request);
    }

    @PostMapping("/api/sample/table")
    public SampleService.TableSample table(@RequestBody TableRequest request) {
        return service.table(request.table(), request.where(), request.alias(), request.orderBy(), request.select());
    }

    @PostMapping("/api/sample/join")
    public SampleService.JoinSample join(@RequestBody JoinRequest request) {
        return service.join(request.left(), request.right(), request.leftColumn(), request.rightColumn(),
                request.where(), request.leftAlias(), request.rightAlias(), request.orderBy(), request.select());
    }
}
