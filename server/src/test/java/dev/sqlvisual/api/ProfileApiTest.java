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

import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.equalTo;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 테이블 프로필: 컬럼마다 NULL 수·서로 다른 값 수·최솟값·최댓값·평균을 DB가 전체 데이터로 정확히 센다(표본으로 어림하지 않는다).
 */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class ProfileApiTest {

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

    private void sql(String s) {
        manager.current().execute(s, 10);
    }

    @BeforeEach
    void setUp() {
        sql("DROP TABLE IF EXISTS P_ITEMS");
        sql("DROP TABLE IF EXISTS P_EMPTY");
        sql("CREATE TABLE P_ITEMS(ID NUMBER, CITY VARCHAR2(10), AMOUNT NUMBER, MEMO VARCHAR2(10))");
        sql("INSERT INTO P_ITEMS VALUES (1,'Seoul',100,NULL),(2,'Busan',200,'x'),(3,'Seoul',NULL,NULL),(4,NULL,300,NULL)");
        sql("CREATE TABLE P_EMPTY(ID NUMBER, NAME VARCHAR2(10))");
        manager.current().commit();
    }

    private ResultActions post(String path, String json) throws Exception {
        return mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(path)
                .contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void countsEveryColumnOverTheWholeTable() throws Exception {
        post("/api/profile", "{\"table\":\"P_ITEMS\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.table").value("P_ITEMS"))
                .andExpect(jsonPath("$.rows").value(4))
                .andExpect(jsonPath("$.columns[*].name", contains("ID", "CITY", "AMOUNT", "MEMO")))
                .andExpect(jsonPath("$.columns[0].nulls").value(0))
                .andExpect(jsonPath("$.columns[0].distinct").value(4))
                .andExpect(jsonPath("$.columns[0].min").value(1))
                .andExpect(jsonPath("$.columns[0].max").value(4))
                .andExpect(jsonPath("$.columns[0].avg").value("2.5")) // 정확한 소수는 글자로(자릿수를 잃지 않게)
                .andExpect(jsonPath("$.columns[0].key").value(true))
                .andExpect(jsonPath("$.columns[1].nulls").value(1))
                .andExpect(jsonPath("$.columns[1].distinct").value(2))
                .andExpect(jsonPath("$.columns[1].min").value("Busan"))
                .andExpect(jsonPath("$.columns[1].max").value("Seoul"))
                .andExpect(jsonPath("$.columns[1].avg").value(nullValue()))
                .andExpect(jsonPath("$.columns[1].key").value(false))
                .andExpect(jsonPath("$.columns[2].nulls").value(1))
                .andExpect(jsonPath("$.columns[2].distinct").value(3))
                .andExpect(jsonPath("$.columns[2].avg").value(200))
                .andExpect(jsonPath("$.columns[3].nulls").value(3))
                .andExpect(jsonPath("$.columns[3].distinct").value(1))
                .andExpect(jsonPath("$.columns[3].error").value(nullValue()));
    }

    @Test
    void anEmptyTableHasNoKeyAndNoMinOrMax() throws Exception {
        post("/api/profile", "{\"table\":\"P_EMPTY\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows").value(0))
                .andExpect(jsonPath("$.columns[0].nulls").value(0))
                .andExpect(jsonPath("$.columns[0].distinct").value(0))
                .andExpect(jsonPath("$.columns[0].min").value(nullValue()))
                .andExpect(jsonPath("$.columns[0].key").value(false));
    }

    @Test
    void topValuesCountNullAsAValueAndTieBreakByValue() throws Exception {
        post("/api/profile/values", "{\"table\":\"P_ITEMS\",\"column\":\"CITY\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.column").value("CITY"))
                .andExpect(jsonPath("$.rows").value(4))
                .andExpect(jsonPath("$.groups").value(3))
                .andExpect(jsonPath("$.values", hasSize(3)))
                .andExpect(jsonPath("$.values[0].value").value("Seoul"))
                .andExpect(jsonPath("$.values[0].count").value(2))
                .andExpect(jsonPath("$.values[1].value").value("Busan"))
                .andExpect(jsonPath("$.values[2].value").value(nullValue()))
                .andExpect(jsonPath("$.values[2].count").value(1));
    }

    @Test
    void topValuesStopAtFiveButKnowHowManyGroupsThereAre() throws Exception {
        sql("INSERT INTO P_ITEMS SELECT X + 10, NULL, NULL, NULL FROM SYSTEM_RANGE(1, 20)");
        post("/api/profile/values", "{\"table\":\"P_ITEMS\",\"column\":\"ID\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.values", hasSize(5)))
                .andExpect(jsonPath("$.groups").value(24))
                .andExpect(jsonPath("$.rows").value(24))
                .andExpect(jsonPath("$.values[0].value").value(1))
                .andExpect(jsonPath("$.values[0].count").value(1));
    }

    @Test
    void unknownTableOrColumnIsAnError() throws Exception {
        post("/api/profile", "{\"table\":\"NOPE\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", containsString("NOPE 테이블이 없습니다")));
        post("/api/profile/values", "{\"table\":\"P_ITEMS\",\"column\":\"NOPE\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", containsString("NOPE")));
    }

    @Test
    void namesAreQuotedSoMixedCaseTablesWork() throws Exception {
        sql("CREATE TABLE \"Mixed\"(\"Weird Col\" NUMBER)");
        sql("INSERT INTO \"Mixed\" VALUES (7),(7)");
        post("/api/profile", "{\"table\":\"Mixed\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.columns[0].name", equalTo("Weird Col")))
                .andExpect(jsonPath("$.columns[0].distinct").value(1))
                .andExpect(jsonPath("$.columns[0].key").value(false));
        sql("DROP TABLE \"Mixed\"");
    }
}
