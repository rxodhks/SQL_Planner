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
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * 행 추적: 결과의 한 행이 어느 테이블의 어느 행에서 왔는지.
 * DB가 같은 FROM·WHERE로 결과 컬럼과 각 테이블의 모든 컬럼을 한 줄로 돌려준다(짝 맞추기는 DB가 한다).
 */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class TraceApiTest {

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
        sql("DROP TABLE IF EXISTS T_ORDERS");
        sql("DROP TABLE IF EXISTS T_CUSTOMERS");
        sql("CREATE TABLE T_CUSTOMERS(CUSTOMER_ID VARCHAR2(5), CITY VARCHAR2(10))");
        sql("INSERT INTO T_CUSTOMERS VALUES ('C1','Seoul'),('C2','Busan'),('C3','Seoul')");
        sql("CREATE TABLE T_ORDERS(ORDER_NO NUMBER, CUSTOMER_ID VARCHAR2(5), AMOUNT NUMBER)");
        sql("INSERT INTO T_ORDERS VALUES (1,'C1',100),(2,'C2',200),(3,'C1',300),(4,'C9',10)");
        manager.current().commit();
    }

    private ResultActions trace(String json) throws Exception {
        return mvc.perform(post("/api/trace").contentType(MediaType.APPLICATION_JSON).content(json));
    }

    @Test
    void returnsTheResultColumnsAndEveryTablesColumnsOnOneLinePerJoinedRow() throws Exception {
        trace("""
                {"table":"T_ORDERS","alias":"o",
                 "joins":[{"table":"T_CUSTOMERS","alias":"c","kind":"INNER","on":"o.customer_id = c.customer_id"}],
                 "where":"o.amount >= 100","columns":["o.order_no","c.city"],"order":"o.order_no"}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.keys").value(2))
                .andExpect(jsonPath("$.parts[*].name", contains("T_ORDERS", "T_CUSTOMERS")))
                .andExpect(jsonPath("$.parts[*].call", contains("o", "c")))
                .andExpect(jsonPath("$.parts[0].columns", contains("ORDER_NO", "CUSTOMER_ID", "AMOUNT")))
                .andExpect(jsonPath("$.parts[1].columns", contains("CUSTOMER_ID", "CITY")))
                .andExpect(jsonPath("$.rows", hasSize(3)))
                // 결과 컬럼 2개 + 주문 3개 + 고객 2개
                .andExpect(jsonPath("$.rows[0]", contains(1, "Seoul", 1, "C1", 100, "C1", "Seoul")))
                .andExpect(jsonPath("$.rows[1]", contains(2, "Busan", 2, "C2", 200, "C2", "Busan")))
                .andExpect(jsonPath("$.rows[2]", contains(3, "Seoul", 3, "C1", 300, "C1", "Seoul")))
                .andExpect(jsonPath("$.truncated").value(false));
    }

    @Test
    void anOuterJoinsMissingSideComesBackAsNulls() throws Exception {
        trace("""
                {"table":"T_CUSTOMERS","alias":"c",
                 "joins":[{"table":"T_ORDERS","alias":"o","kind":"LEFT","on":"o.customer_id = c.customer_id"}],
                 "columns":["c.customer_id","o.order_no"],"order":"c.customer_id, o.order_no"}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows", hasSize(4)))
                // C3는 주문이 없어 주문 쪽이 모두 NULL: [결과 2개, 고객 2개, 주문 3개]
                .andExpect(jsonPath("$.rows[3]", contains(equalTo("C3"), nullValue(), equalTo("C3"), equalTo("Seoul"), nullValue(), nullValue(), nullValue())));
    }

    @Test
    void groupKeysOnlyReturnEveryRowOfEveryGroup() throws Exception {
        trace("""
                {"table":"T_ORDERS","alias":"o",
                 "joins":[{"table":"T_CUSTOMERS","alias":"c","kind":"INNER","on":"o.customer_id = c.customer_id"}],
                 "columns":["c.city"]}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.keys").value(1))
                .andExpect(jsonPath("$.rows", hasSize(3)));
    }

    @Test
    void noColumnsMeansTheWholeTableIsOneGroup() throws Exception {
        trace("""
                {"table":"T_ORDERS","alias":"o","columns":[]}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.keys").value(0))
                .andExpect(jsonPath("$.parts[0].columns", contains("ORDER_NO", "CUSTOMER_ID", "AMOUNT")))
                .andExpect(jsonPath("$.rows", hasSize(4)));
    }

    @Test
    void anInlineViewJoinedInGetsItsColumnsFromTheDb() throws Exception {
        trace("""
                {"table":"T_CUSTOMERS","alias":"c",
                 "joins":[{"subquery":"SELECT customer_id, SUM(amount) AS total FROM T_ORDERS GROUP BY customer_id",
                           "alias":"t","kind":"INNER","on":"t.customer_id = c.customer_id"}],
                 "columns":["c.customer_id","t.total"],"order":"c.customer_id"}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.parts[1].name").value("t"))
                .andExpect(jsonPath("$.parts[1].columns", contains("CUSTOMER_ID", "TOTAL")))
                .andExpect(jsonPath("$.rows[0]", contains("C1", 400, "C1", "Seoul", "C1", 400)));
    }

    @Test
    void stopsAtTheRowCapAndSaysSo() throws Exception {
        sql("INSERT INTO T_ORDERS SELECT X + 10, 'C1', 1 FROM SYSTEM_RANGE(1, 600)");
        trace("""
                {"table":"T_ORDERS","alias":"o","columns":["o.order_no"],"order":"o.order_no"}
                """)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows", hasSize(TraceService.ROWS)))
                .andExpect(jsonPath("$.truncated").value(true));
    }

    @Test
    void refusesAnythingThatIsNotAPlainRead() throws Exception {
        trace("""
                {"table":"T_ORDERS","alias":"o","where":"1=1; DROP TABLE T_ORDERS","columns":["o.order_no"]}
                """)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", containsString("미리 실행하지 않는")));
        trace("""
                {"table":"T_ORDERS","alias":"o","columns":["(SELECT NEXTVAL('X'))"]}
                """)
                .andExpect(status().isBadRequest());
    }
}
