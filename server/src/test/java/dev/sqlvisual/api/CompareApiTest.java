package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import java.nio.file.Path;

import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 테이블 프로필: 컬럼마다 NULL 수·서로 다른 값 수·최솟값·최댓값·평균을 DB가 전체 데이터로 정확히 센다(표본으로 어림하지 않는다).
 */
/** 결과 비교 API: 두 조회 결과를 DB가 비교하고, 조회가 아닌 문장은 400으로 거절한다 */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class CompareApiTest {

    @TempDir
    static Path dataDir;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("sqlplanner.data-dir", () -> dataDir.toString());
    }

    @Autowired
    MockMvc mvc;

    @Autowired
    EngineManager manager;

    @BeforeEach
    void setUp() {
        manager.current().execute("DROP TABLE IF EXISTS C_T", 10);
        manager.current().execute("CREATE TABLE C_T(ID NUMBER)", 10);
        manager.current().execute("INSERT INTO C_T VALUES (1),(2),(2)", 10);
        manager.current().commit();
    }

    private ResultActions post(String json) throws Exception {
        return mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/api/compare")
                .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void comparesTwoQueries() throws Exception {
        post("{\"base\":\"SELECT id FROM c_t\",\"other\":\"SELECT id FROM c_t WHERE id = 2\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.baseRows").value(3))
                .andExpect(jsonPath("$.otherRows").value(2))
                .andExpect(jsonPath("$.same").value(2))
                .andExpect(jsonPath("$.differentGroups").value(1))
                .andExpect(jsonPath("$.rows[0].values[0]").value(1))
                .andExpect(jsonPath("$.rows[0].base").value(1))
                .andExpect(jsonPath("$.rows[0].other").value(0));
    }

    @Test
    void refusesStatementsThatChangeData() throws Exception {
        post("{\"base\":\"SELECT id FROM c_t\",\"other\":\"DELETE FROM c_t\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", containsString("비교는 조회 문장")));
    }
}
