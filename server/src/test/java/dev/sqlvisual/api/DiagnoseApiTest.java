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
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 결과가 0행일 때: 어느 단계(FROM·JOIN·WHERE 조건)에서 행이 다 빠졌는지와, 조건 값이 실제 값과 어떻게 다른지. */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class DiagnoseApiTest {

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
        sql("DROP TABLE IF EXISTS D_ORDERS");
        sql("DROP TABLE IF EXISTS D_CUSTOMERS");
        sql("CREATE TABLE D_CUSTOMERS(CUSTOMER_ID VARCHAR2(5), CITY VARCHAR2(10))");
        sql("INSERT INTO D_CUSTOMERS VALUES ('C1','Seoul'),('C2','Busan'),('C3','Seoul')");
        sql("CREATE TABLE D_ORDERS(ORDER_NO NUMBER, CUSTOMER_ID VARCHAR2(5), STATUS VARCHAR2(5), AMOUNT NUMBER)");
        sql("INSERT INTO D_ORDERS VALUES (1,'C1','y',100),(2,'C2','y',200),(3,'C3','n',300),(4,'C1',' y ',50),(5,'C9','N',10)");
        manager.current().commit();
    }

    private ResultActions diagnose(String json) throws Exception {
        return mvc.perform(post("/api/diagnose/empty").contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void findsTheConditionWhereEveryRowDropsAndSimilarActualValues() throws Exception {
        diagnose("""
                {"table":"D_ORDERS","alias":"o",
                 "joins":[{"table":"D_CUSTOMERS","alias":"c","kind":"INNER","on":"o.customer_id = c.customer_id"}],
                 "conditions":["o.amount >= 100","c.city = 'Seoul'","o.status = 'Y'"]}
                """)
                .andExpect(status().isOk())
                // FROM 5행 → JOIN 4행(C9는 짝 없음)
                .andExpect(jsonPath("$.steps[*].rows", contains(5, 4)))
                .andExpect(jsonPath("$.steps[0].label").value("D_ORDERS"))
                .andExpect(jsonPath("$.steps[1].label").value("INNER JOIN D_CUSTOMERS"))
                // 조건을 하나씩 더하면 3 → 2 → 0, 조건 하나만 걸면 3, 3, 0
                .andExpect(jsonPath("$.conditions[*].after", contains(3, 2, 0)))
                .andExpect(jsonPath("$.conditions[*].alone", contains(3, 3, 0)))
                // 범인 o.status = 'Y': 대소문자·공백만 다른 값 'y'(2행), ' y '(1행)
                .andExpect(jsonPath("$.hint.condition").value(2))
                .andExpect(jsonPath("$.hint.column").value("o.status"))
                .andExpect(jsonPath("$.hint.value").value("Y"))
                .andExpect(jsonPath("$.hint.near[*].value", contains("y", " y ")))
                .andExpect(jsonPath("$.hint.near[*].rows", contains(2, 1)));
    }

    @Test
    void withoutSimilarValuesShowsTheMostCommonValues() throws Exception {
        diagnose("""
                {"table":"D_CUSTOMERS","alias":null,"conditions":["city = 'Daegu'"]}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.steps[*].rows", contains(3)))
                .andExpect(jsonPath("$.conditions[0].after").value(0))
                .andExpect(jsonPath("$.hint.near", hasSize(0)))
                .andExpect(jsonPath("$.hint.common[*].value", contains("Seoul", "Busan")))
                .andExpect(jsonPath("$.hint.common[*].rows", contains(2, 1)));
    }

    @Test
    void joinWithNoPairsIsTheStepThatEmptiesAndNumbersAreHintedToo() throws Exception {
        diagnose("""
                {"table":"D_ORDERS","alias":"o",
                 "joins":[{"table":"D_CUSTOMERS","alias":"c","kind":"INNER","on":"o.customer_id = c.customer_id || 'x'"}],
                 "conditions":[]}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.steps[*].rows", contains(5, 0)))
                .andExpect(jsonPath("$.hint").value(nullValue()));
        diagnose("""
                {"table":"D_ORDERS","alias":null,"conditions":["amount = 999"]}
                """)
                .andExpect(jsonPath("$.hint.column").value("amount"))
                .andExpect(jsonPath("$.hint.value").value("999"))
                .andExpect(jsonPath("$.hint.common", hasSize(5)));
    }

    @Test
    void conditionsAreCheckedLikeWhere() throws Exception {
        diagnose("""
                {"table":"D_ORDERS","alias":null,"conditions":["1=1) OR (1=1"]}
                """)
                .andExpect(status().isBadRequest());
        diagnose("""
                {"table":"D_ORDERS","alias":null,"conditions":["order_no IN (DELETE FROM D_ORDERS)"]}
                """)
                .andExpect(status().isBadRequest());
    }
}
