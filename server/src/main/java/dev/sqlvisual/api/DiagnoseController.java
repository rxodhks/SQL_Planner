package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** 결과가 0행일 때 어느 단계에서 행이 다 빠졌는지(조회만 한다). */
@RestController
public class DiagnoseController {

    private final DiagnoseService service;

    public DiagnoseController(DiagnoseService service) {
        this.service = service;
    }

    @PostMapping("/api/diagnose/empty")
    public DiagnoseService.Diagnosis empty(@RequestBody DiagnoseService.Request request) {
        return service.empty(request);
    }
}
