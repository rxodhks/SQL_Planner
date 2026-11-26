package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** 타이핑 중 캔버스용 대표 행. 실행 결과와 별개로, 행 수와 시간에 제한을 둔다. */
@RestController
public class SampleController {

    /** where·alias·orderBy는 선택. where가 있으면 통과 여부(keep), orderBy가 있으면 순위(rank)를 함께 준다. */
    /** select는 선택. 있으면 행마다 SELECT 식의 값(values)을 함께 준다. */
    /** subquery가 있으면 테이블 대신 그 서브쿼리(인라인 뷰)에서 고른다. */
    public record TableRequest(String table, String subquery, String where, String alias,
                               List<SampleService.OrderItem> orderBy, List<String> select, String with) {
    }

    /**
     * 조인. 왼쪽은 left(또는 leftSubquery)와 그 뒤에 이미 이은 prior, 오른쪽은 이번에 잇는 right(또는 rightSubquery).
     * on은 사용자가 쓴 ON 조건(USING·NATURAL은 화면에서 같은 뜻의 조건으로 바꿔 보낸다), cross면 조건 없이 모든 짝.
     * on·cross가 없으면 leftColumn = rightColumn.
     */
    public record JoinRequest(String left, String leftSubquery, String leftAlias, List<FromChain.Item> prior,
                              String right, String rightSubquery, String rightAlias, String on, Boolean cross,
                              String leftColumn, String rightColumn, String where,
                              List<SampleService.OrderItem> orderBy, List<String> select, String with) {
    }

    /** rows: 돌려줄 앞쪽 행 수(없으면 6, 최대 50) */
    public record SubqueryRequest(String sql, String with, Integer rows, SampleService.Head head) {
    }

    private final SampleService service;
    private final GroupService groups;
    private final DmlPreviewService dml;
    private final LimitService limits;
    private final SetOpService setops;
    private final WindowService windows;

    private final dev.sqlvisual.engine.EngineManager manager;

    public SampleController(SampleService service, GroupService groups, DmlPreviewService dml, LimitService limits,
                            SetOpService setops, WindowService windows, dev.sqlvisual.engine.EngineManager manager) {
        this.manager = manager;
        this.service = service;
        this.groups = groups;
        this.dml = dml;
        this.limits = limits;
        this.setops = setops;
        this.windows = windows;
    }

    /** 행 개수 제한(FETCH·LIMIT·ROWNUM): 실제 결과 순서에서 잘리는 곳 근처의 행. */
    @PostMapping("/api/sample/limit")
    public LimitService.LimitSample limit(@RequestBody LimitService.LimitRequest request,
                                          @RequestParam(value = "chunk", required = false) Integer chunk) {
        try (Chunk c = Chunk.open(manager.current(), chunk)) {
            return limits.limit(request);
        }
    }

    /** 집합 연산: 가지마다 앞쪽 행과 그 행이 결과에 남는지, 전체 결과의 앞쪽 행 */
    @PostMapping("/api/sample/setop")
    public SetOpService.SetOpSample setop(@RequestBody SetOpService.SetOpRequest request) {
        return setops.setop(request);
    }

    /** 분석 함수: 전체 데이터에서 계산한 값을 파티션·창 순서로 세운 앞쪽 행 */
    @PostMapping("/api/sample/window")
    public WindowService.WindowSample window(@RequestBody WindowService.WindowRequest request,
                                             @RequestParam(value = "chunk", required = false) Integer chunk) {
        try (Chunk c = Chunk.open(manager.current(), chunk)) {
            return windows.window(request);
        }
    }

    /** INSERT·UPDATE·DELETE로 바뀔 행 미리보기. 데이터는 바뀌지 않는다. */
    @PostMapping("/api/preview/dml")
    public DmlPreviewService.DmlPreview previewDml(@RequestBody DmlPreviewService.DmlRequest request) {
        return dml.preview(request);
    }

    public record ParseRequest(String sql) {
    }

    /**
     * 실행하지 않고 DB가 해석만 해 본다(데이터를 바꾸는 단어가 들어 있어 미리 실행하지 않는 문장).
     * 받아들이면 200, 거절하면 그 DB 오류(400).
     */
    @PostMapping("/api/preview/parse")
    public java.util.Map<String, Boolean> parse(@RequestBody ParseRequest request) {
        DmlPreviewService.parse(manager.current(), request.sql() == null ? "" : request.sql(), true);
        return java.util.Map.of("ok", true);
    }

    /** ALTER TABLE … ADD 컬럼: 기존 행에 들어갈 값. 데이터는 바뀌지 않는다. */
    @PostMapping("/api/preview/add-column")
    public DmlPreviewService.AddColumnPreview previewAddColumn(@RequestBody DmlPreviewService.AddColumnRequest request) {
        return dml.addColumn(request);
    }

    /** MERGE로 바뀌는·지워지는·새로 들어가는 행. 데이터는 바뀌지 않는다. */
    @PostMapping("/api/preview/merge")
    public DmlPreviewService.MergePreview previewMerge(@RequestBody DmlPreviewService.MergeRequest request) {
        return dml.merge(request);
    }

    /** INSERT ALL·FIRST: INTO마다 들어갈 행. 데이터는 바뀌지 않는다. */
    @PostMapping("/api/preview/insert-multi")
    public DmlPreviewService.InsertMultiPreview previewInsertMulti(@RequestBody DmlPreviewService.InsertMultiRequest request) {
        return dml.insertMulti(request);
    }

    /** 제약을 추가할 때 어기는 행. 데이터는 바뀌지 않는다. */
    @PostMapping("/api/preview/constraint")
    public DmlPreviewService.ConstraintPreview previewConstraint(@RequestBody DmlPreviewService.ConstraintRequest request) {
        return dml.constraint(request);
    }

    /** GROUP BY: 그룹 결과(전체 데이터로 계산)와 그룹마다 대표 행. */
    @PostMapping("/api/sample/group")
    public GroupService.GroupSample group(@RequestBody GroupService.GroupRequest request,
                                          @RequestParam(value = "chunk", required = false) Integer chunk) {
        try (Chunk c = Chunk.open(manager.current(), chunk)) {
            return groups.group(request);
        }
    }

    @PostMapping("/api/sample/table")
    public SampleService.TableSample table(@RequestBody TableRequest request,
                                           @RequestParam(value = "chunk", required = false) Integer chunk) {
        try (Chunk c = Chunk.open(manager.current(), chunk)) {
            return service.table(request.table(), request.subquery(), request.where(), request.alias(), request.orderBy(),
                    request.select(), request.with());
        }
    }

    /** 서브쿼리를 따로 실행한 결과(앞쪽 몇 행과 전체 행 수). IN·EXISTS 서브쿼리와 인라인 뷰를 보여 줄 때 쓴다. */
    @PostMapping("/api/sample/subquery")
    public SampleService.SubquerySample subquery(@RequestBody SubqueryRequest request,
                                                 @RequestParam(value = "chunk", required = false) Integer chunk) {
        try (Chunk c = Chunk.open(manager.current(), chunk)) {
            return service.subquery(request.sql(), request.with(), request.rows(), request.head());
        }
    }

    @PostMapping("/api/sample/join")
    public SampleService.JoinSample join(@RequestBody JoinRequest request,
                                         @RequestParam(value = "chunk", required = false) Integer chunk) {
        try (Chunk c = Chunk.open(manager.current(), chunk)) {
            return service.join(new SampleService.JoinSpec(request.left(), request.leftSubquery(), request.leftAlias(),
                    request.prior(), request.right(), request.rightSubquery(), request.rightAlias(), request.on(),
                    Boolean.TRUE.equals(request.cross()), request.leftColumn(), request.rightColumn(), request.where(),
                    request.orderBy(), request.select(), request.with()));
        }
    }

}
