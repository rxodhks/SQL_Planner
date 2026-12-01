package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** 결과 비교: 두 조회 문장의 결과를 DB가 전체 행으로 비교한다(조회만 한다). */
@RestController
public class CompareController {

    private final CompareService service;

    public CompareController(CompareService service) {
        this.service = service;
    }

    @PostMapping("/api/compare")
    public CompareService.Comparison compare(@RequestBody CompareService.Request request) {
        return service.compare(request);
    }
}
