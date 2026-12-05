package dev.sqlvisual.engine;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** 되돌리며 미리보기: 글에서 부르는 프로그램 이름을 찾을 낱말(문자열·주석 속 낱말은 빼고) */
class OracleRehearseWordsTest {

    @Test
    void packageCallsGiveBothPartsAndStringsAndCommentsAreIgnored() {
        assertThat(java.util.List.copyOf(OracleEngine.words("BEGIN sw_pkg.add_one; -- not_this\n log_it('not_that'); /* nor_this */ END;")))
                .containsExactly("BEGIN", "SW_PKG", "ADD_ONE", "LOG_IT", "END");
    }

    @Test
    void quotedNamesAndKoreanWords() {
        assertThat(java.util.List.copyOf(OracleEngine.words("BEGIN \"Quoted\"; 주문_처리(1); END;"))).containsExactly("BEGIN", "주문_처리", "END");
    }
}
