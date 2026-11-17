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

import java.nio.file.Path;

import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsInAnyOrder;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.emptyString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class SampleApiTest {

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
        sql("DROP TABLE IF EXISTS S_ORDERS");
        sql("DROP TABLE IF EXISTS S_CUSTOMERS");
        sql("CREATE TABLE S_CUSTOMERS(CUSTOMER_ID VARCHAR2(5), NAME VARCHAR2(10))");
        sql("INSERT INTO S_CUSTOMERS VALUES ('C1','a'),('C2','b'),('C3','c'),('C4','d')");
        sql("CREATE TABLE S_ORDERS(ORDER_NO NUMBER, CUSTOMER_ID VARCHAR2(5))");
        sql("INSERT INTO S_ORDERS VALUES (1,'C1'),(2,'C2'),(3,'C3'),(4,'C1'),(5,'C9'),(6,NULL)");
        manager.current().commit();
    }

    private org.springframework.test.web.servlet.ResultActions call(String path, String json) throws Exception {
        return mvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void tableSampleIsLimitedToFiveRowsAndAcceptsLowerCaseNames() throws Exception {
        call("/api/sample/table", "{\"table\":\"s_orders\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.table").value("S_ORDERS"))
                .andExpect(jsonPath("$.columns", contains("ORDER_NO", "CUSTOMER_ID")))
                .andExpect(jsonPath("$.rows", hasSize(5)));
    }

    @Test
    void unknownTableIsABadRequest() throws Exception {
        call("/api/sample/table", "{\"table\":\"NOPE\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("NOPE 테이블이 없습니다"));
    }

    @Test
    void joinSampleMixesMatchedAndUnmatchedRowsFromTheDatabase() throws Exception {
        call("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"s_customers\","
                + "\"leftColumn\":\"customer_id\",\"rightColumn\":\"CUSTOMER_ID\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.left.table").value("S_ORDERS"))
                .andExpect(jsonPath("$.left.columns", contains("ORDER_NO", "CUSTOMER_ID")))
                .andExpect(jsonPath("$.right.table").value("S_CUSTOMERS"))
                .andExpect(jsonPath("$.right.columns", contains("CUSTOMER_ID", "NAME")))
                // 짝 없는 주문: C9, 고객 번호가 NULL인 주문
                .andExpect(jsonPath("$.leftOnly", hasSize(2)))
                .andExpect(jsonPath("$.leftOnly[*][0]", containsInAnyOrder(5, 6)))
                // 5행 중 남은 3행은 짝 있는 행
                .andExpect(jsonPath("$.matched", hasSize(3)))
                .andExpect(jsonPath("$.matched[0].left", hasSize(2)))
                .andExpect(jsonPath("$.matched[0].right", hasSize(2)))
                // 주문이 없는 고객
                .andExpect(jsonPath("$.rightOnly", hasSize(1)))
                .andExpect(jsonPath("$.rightOnly[0][0]").value("C4"));
    }

    @Test
    void matchedPairsReallyMatchOnTheJoinColumns() throws Exception {
        String body = call("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\","
                + "\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\"}")
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        java.util.List<java.util.Map<String, java.util.List<Object>>> matched =
                com.jayway.jsonpath.JsonPath.read(body, "$.matched");
        org.assertj.core.api.Assertions.assertThat(matched).isNotEmpty();
        for (var pair : matched) {
            org.assertj.core.api.Assertions.assertThat(pair.get("left").get(1)).isEqualTo(pair.get("right").get(0));
        }
    }

    @Test
    void unknownColumnIsABadRequest() throws Exception {
        call("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\","
                + "\"leftColumn\":\"NOPE\",\"rightColumn\":\"CUSTOMER_ID\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("S_ORDERS에 NOPE 컬럼이 없습니다"));
    }

    @Test
    void databaseErrorsComeBackAsBadRequests() throws Exception {
        // 숫자 컬럼과 문자 컬럼을 비교하면 H2가 'C1'을 숫자로 바꾸지 못한다.
        call("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\","
                + "\"leftColumn\":\"ORDER_NO\",\"rightColumn\":\"CUSTOMER_ID\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", not(emptyString())));
    }

    @Test
    void samplingDoesNotCommitPendingChanges() throws Exception {
        sql("INSERT INTO S_CUSTOMERS VALUES ('C5','e')");
        call("/api/sample/table", "{\"table\":\"S_CUSTOMERS\"}").andExpect(status().isOk());
        manager.current().rollback();
        call("/api/sample/table", "{\"table\":\"S_CUSTOMERS\"}")
                .andExpect(jsonPath("$.rows", hasSize(4)));
    }

    @Test
    void largeTablesWithoutIndexesStillSampleQuickly() throws Exception {
        // 가져온 CSV처럼 인덱스가 없는 3만 행 테이블 두 개. 왼쪽 K1~K4와 오른쪽 K30001~K30005는 짝이 없다.
        sql("DROP TABLE IF EXISTS BIG_L");
        sql("DROP TABLE IF EXISTS BIG_R");
        sql("CREATE TABLE BIG_L(ID NUMBER, REF VARCHAR2(10))");
        sql("CREATE TABLE BIG_R(REF VARCHAR2(10), NAME VARCHAR2(10))");
        sql("INSERT INTO BIG_L SELECT X, 'K' || X FROM SYSTEM_RANGE(1, 30000)");
        sql("INSERT INTO BIG_R SELECT 'K' || X, 'n' FROM SYSTEM_RANGE(5, 30005)");
        manager.current().commit();
        long started = System.nanoTime();
        var response = call("/api/sample/join",
                "{\"left\":\"BIG_L\",\"right\":\"BIG_R\",\"leftColumn\":\"REF\",\"rightColumn\":\"REF\"}")
                .andReturn().getResponse();
        long ms = (System.nanoTime() - started) / 1_000_000;
        String body = response.getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        org.assertj.core.api.Assertions.assertThat(response.getStatus()).as(body).isEqualTo(200);
        java.util.List<Object> leftOnly = com.jayway.jsonpath.JsonPath.read(body, "$.leftOnly[*][0]");
        org.assertj.core.api.Assertions.assertThat(leftOnly).as(body).isNotEmpty();
        java.util.List<Object> matched = com.jayway.jsonpath.JsonPath.read(body, "$.matched");
        org.assertj.core.api.Assertions.assertThat(matched).as(body).isNotEmpty();
        org.assertj.core.api.Assertions.assertThat(ms).as("join sample took %d ms", ms).isLessThan(1500);
    }
}
