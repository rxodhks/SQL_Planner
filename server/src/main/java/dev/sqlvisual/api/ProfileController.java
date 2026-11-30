package dev.sqlvisual.api;

import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/** 테이블 프로필: 컬럼마다 NULL·서로 다른 값·최솟값·최댓값·평균과 자주 나오는 값(조회만 한다). */
@RestController
public class ProfileController {

    private final ProfileService service;

    public ProfileController(ProfileService service) {
        this.service = service;
    }

    @PostMapping("/api/profile")
    public ProfileService.Profile profile(@RequestBody ProfileService.Request request) {
        return service.profile(request);
    }

    @PostMapping("/api/profile/values")
    public ProfileService.Values values(@RequestBody ProfileService.ValuesRequest request) {
        return service.values(request);
    }
}
