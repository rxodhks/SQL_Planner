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

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasItem;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 실행 계획: 실행하지 않고 DB가 세운 계획(테이블을 읽는 순서·방법, 비용·예상 행 수). */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class ExplainApiTest {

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
        sql("DROP TABLE IF EXISTS P_ORDERS");
        sql("DROP TABLE IF EXISTS P_CUSTOMERS");
        sql("CREATE TABLE P_CUSTOMERS(CUSTOMER_ID VARCHAR2(5) PRIMARY KEY, CITY VARCHAR2(10))");
        sql("INSERT INTO P_CUSTOMERS VALUES ('C1','Seoul'),('C2','Busan')");
        sql("CREATE TABLE P_ORDERS(ORDER_NO NUMBER PRIMARY KEY, CUSTOMER_ID VARCHAR2(5), AMOUNT NUMBER)");
        sql("INSERT INTO P_ORDERS VALUES (1,'C1',100),(2,'C2',200),(3,'C1',300)");
        manager.current().commit();
    }

    private ResultActions explain(String sql) throws Exception {
        return mvc.perform(post("/api/explain").contentType(MediaType.APPLICATION_JSON)
                .content(new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(java.util.Map.of("sql", sql))));
    }

    private long orders() {
        return ((Number) manager.current().execute("SELECT COUNT(*) FROM P_ORDERS", 1).rows().get(0).get(0)).longValue();
    }

    @Test
    void selectIsActuallyRunAndH2sAnalyzedPlanIsShownAsIs() throws Exception {
        explain("SELECT * FROM P_ORDERS o JOIN P_CUSTOMERS c ON o.customer_id = c.customer_id WHERE o.amount > 100;")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.source").value("EXPLAIN ANALYZE"))
                // H2가 준 원문 그대로: 실제로 읽은 수(scanCount)와 읽는 방법
                .andExpect(jsonPath("$.text").value(org.hamcrest.Matchers.containsString("/* PUBLIC.P_ORDERS.tableScan */")))
                .andExpect(jsonPath("$.text").value(org.hamcrest.Matchers.containsString("/* scanCount: 4 */")))
                .andExpect(jsonPath("$.nodes").isEmpty())
                .andExpect(jsonPath("$.rolledBack").value(false));
    }

    @Test
    void dataChangingStatementsAreRunThenRolledBackKeepingEarlierUncommittedChanges() throws Exception {
        // 커밋하지 않은 변경이 먼저 있어도: 되돌리기 지점까지만 되돌려 그 변경은 남는다
        sql("INSERT INTO P_ORDERS VALUES (4,'C2',400)");
        explain("DELETE FROM P_ORDERS WHERE order_no <= 4")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rolledBack").value(true))
                .andExpect(jsonPath("$.text").value(org.hamcrest.Matchers.containsString("scanCount")));
        assertThat(orders()).isEqualTo(4);
        manager.current().rollback();
        assertThat(orders()).isEqualTo(3);
    }

    @Test
    void sequenceNumbersAreNotRolledBackSoItSaysSo() throws Exception {
        sql("CREATE SEQUENCE P_SEQ START WITH 10");
        explain("INSERT INTO P_ORDERS VALUES (P_SEQ.NEXTVAL, 'C1', 1)")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.notes[0]").value("시퀀스 번호(NEXTVAL)는 되돌려지지 않아 다음 번호로 넘어갔습니다"));
        assertThat(orders()).isEqualTo(3);
    }

    @Test
    void onlyOneQueryOrDmlStatement() throws Exception {
        explain("DROP TABLE P_ORDERS").andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("실행 계획은 조회와 INSERT·UPDATE·DELETE·MERGE 문장만 볼 수 있습니다"));
        explain("SELECT 1 FROM dual; DELETE FROM P_ORDERS").andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("실행 계획은 한 문장씩 볼 수 있습니다"));
        // 문자열·주석 속 세미콜론은 문장을 나누지 않는다
        explain("SELECT ';' FROM P_ORDERS -- ;\n WHERE order_no = 1").andExpect(status().isOk());
        explain("   ").andExpect(status().isBadRequest()).andExpect(jsonPath("$.error").value("실행 계획을 볼 문장이 없습니다"));
        explain("SELECT * FROM NO_SUCH_TABLE").andExpect(status().isBadRequest());
        assertThat(orders()).isEqualTo(3);
    }
}
