package dev.sqlvisual.api;

import com.jayway.jsonpath.JsonPath;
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
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 구조를 바꾸는 문장 미리보기: 실행하지 않고 DB에 물어 새 컬럼 값·제약을 어기는 행을 찾는다. */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class DdlPreviewApiTest {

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
        sql("DROP TABLE IF EXISTS D_SRC");
        sql("DROP TABLE IF EXISTS D_BIG");
        sql("DROP TABLE IF EXISTS D_SMALL");
        sql("DROP TABLE IF EXISTS D_CUSTOMERS");
        sql("CREATE TABLE D_CUSTOMERS(CUSTOMER_ID VARCHAR2(5), NAME VARCHAR2(10))");
        sql("INSERT INTO D_CUSTOMERS VALUES ('C1','a'),('C2','b')");
        sql("CREATE TABLE D_ORDERS(ORDER_NO NUMBER, CUSTOMER_ID VARCHAR2(5), AMOUNT NUMBER)");
        sql("INSERT INTO D_ORDERS VALUES (1,'C1',30),(2,'C2',-10),(2,'C9',50),(4,NULL,20)");
        manager.current().commit();
    }

    private ResultActions call(String path, String json) throws Exception {
        return mvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private long orders() {
        return ((Number) manager.current().execute("SELECT COUNT(*) FROM D_ORDERS", 1).rows().get(0).get(0)).longValue();
    }

    @Test
    void addColumnShowsTheValueEveryRowWouldGet() throws Exception {
        call("/api/preview/add-column", "{\"table\":\"D_ORDERS\",\"defaultValue\":\"UPPER('new')\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(4))
                .andExpect(jsonPath("$.value").value("NEW"))
                .andExpect(jsonPath("$.columns.length()").value(3))
                .andExpect(jsonPath("$.rows.length()").value(4));
        call("/api/preview/add-column", "{\"table\":\"D_ORDERS\"}")
                .andExpect(jsonPath("$.value").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void primaryKeyFindsDuplicateAndNullKeys() throws Exception {
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"PRIMARY\",\"columns\":[\"order_no\"]}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.violating").value(2))
                .andExpect(jsonPath("$.total").value(4))
                .andExpect(jsonPath("$.rows[*][0]", org.hamcrest.Matchers.containsInAnyOrder(2, 2)));
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"PRIMARY\",\"columns\":[\"CUSTOMER_ID\"]}")
                .andExpect(jsonPath("$.violating").value(1));
    }

    @Test
    void uniqueCheckNotNullAndForeignKey() throws Exception {
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"UNIQUE\",\"columns\":[\"CUSTOMER_ID\"]}")
                .andExpect(jsonPath("$.violating").value(0));
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"CHECK\",\"check\":\"AMOUNT > 0\"}")
                .andExpect(jsonPath("$.violating").value(1))
                .andExpect(jsonPath("$.rows[0][2]").value(-10));
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"NOT_NULL\",\"columns\":[\"CUSTOMER_ID\"]}")
                .andExpect(jsonPath("$.violating").value(1));
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"FOREIGN\",\"columns\":[\"CUSTOMER_ID\"],"
                + "\"refTable\":\"D_CUSTOMERS\",\"refColumns\":[\"CUSTOMER_ID\"]}")
                .andExpect(jsonPath("$.violating").value(1))
                .andExpect(jsonPath("$.rows[0][1]").value("C9"));
        assertThat(orders()).isEqualTo(4);
    }

    @Test
    void mergeShowsUpdatedDeletedAndInsertedRowsWithoutRunning() throws Exception {
        sql("CREATE TABLE D_SRC(CUSTOMER_ID VARCHAR2(5), NAME VARCHAR2(10))");
        sql("INSERT INTO D_SRC VALUES ('C1','A1'),('C3','A3'),('C4','A4')");
        manager.current().commit();
        call("/api/preview/merge", "{\"target\":\"D_CUSTOMERS\",\"targetAlias\":\"t\",\"source\":\"D_SRC\",\"sourceAlias\":\"s\","
                + "\"on\":\"t.CUSTOMER_ID = s.CUSTOMER_ID\",\"sets\":[{\"column\":\"NAME\",\"expr\":\"s.NAME\"}],"
                + "\"deleteWhere\":\"t.NAME = 'A1'\","
                + "\"insertColumns\":[\"CUSTOMER_ID\",\"NAME\"],\"insertValues\":[\"s.CUSTOMER_ID\",\"LOWER(s.NAME)\"],\"insertWhere\":\"s.CUSTOMER_ID <> 'C4'\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.columns.length()").value(2))
                .andExpect(jsonPath("$.updatedTotal").value(1))
                .andExpect(jsonPath("$.before[0][1]").value("a"))
                .andExpect(jsonPath("$.after[0][1]").value("A1"))
                .andExpect(jsonPath("$.deleted[0]").value(true))
                .andExpect(jsonPath("$.deletedTotal").value(1))
                .andExpect(jsonPath("$.insertedTotal").value(1))
                .andExpect(jsonPath("$.inserted[0][0]").value("C3"))
                .andExpect(jsonPath("$.inserted[0][1]").value("a3"))
                .andExpect(jsonPath("$.duplicateTargets").value(0));
        call("/api/preview/merge", "{\"target\":\"D_CUSTOMERS\",\"source\":\"D_SRC\",\"on\":\"D_CUSTOMERS.CUSTOMER_ID = D_SRC.CUSTOMER_ID\","
                + "\"sets\":[{\"column\":\"NAME\",\"expr\":\"D_SRC.NAME\"}]}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.updatedTotal").value(1))
                .andExpect(jsonPath("$.insertedTotal").value(0))
                .andExpect(jsonPath("$.deletedTotal").value(org.hamcrest.Matchers.nullValue()));
        assertThat(((Number) manager.current().execute("SELECT COUNT(*) FROM D_CUSTOMERS WHERE NAME IN ('a','b')", 1).rows().get(0).get(0)).intValue()).isEqualTo(2);
    }

    @Test
    void mergeWarnsWhenOneTargetRowMatchesManySourceRows() throws Exception {
        call("/api/preview/merge", "{\"target\":\"D_CUSTOMERS\",\"targetAlias\":\"t\",\"sourceSubquery\":\"SELECT CUSTOMER_ID, AMOUNT FROM D_ORDERS UNION ALL SELECT 'C1', 1 FROM DUAL\","
                + "\"sourceAlias\":\"s\",\"on\":\"t.CUSTOMER_ID = s.CUSTOMER_ID\",\"sets\":[{\"column\":\"NAME\",\"expr\":\"'x'\"}],"
                + "\"insertColumns\":[],\"insertValues\":[]}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.updatedTotal").value(3))
                .andExpect(jsonPath("$.duplicateTargets").value(1));
    }

    @Test
    void insertAllAndFirstSendEachSourceRowToItsBranches() throws Exception {
        sql("CREATE TABLE D_BIG(ORDER_NO NUMBER, AMOUNT NUMBER)");
        sql("CREATE TABLE D_SMALL(ORDER_NO NUMBER, AMOUNT NUMBER)");
        manager.current().commit();
        String branches = "[{\"when\":\"AMOUNT >= 30\",\"table\":\"D_BIG\",\"columns\":[],\"values\":[\"ORDER_NO\",\"AMOUNT\"]},"
                + "{\"when\":\"AMOUNT >= 20\",\"table\":\"D_SMALL\",\"columns\":[\"ORDER_NO\"],\"values\":[\"ORDER_NO\"]},"
                + "{\"when\":null,\"table\":\"D_SMALL\",\"columns\":[],\"values\":[]}]";
        String select = "SELECT ORDER_NO, AMOUNT FROM D_ORDERS";
        call("/api/preview/insert-multi", "{\"mode\":\"ALL\",\"select\":\"" + select + "\",\"branches\":" + branches + "}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.sourceTotal").value(4))
                .andExpect(jsonPath("$.branches[0].total").value(2))
                .andExpect(jsonPath("$.branches[1].total").value(3))
                .andExpect(jsonPath("$.branches[1].omitted[0]").value("AMOUNT"))
                .andExpect(jsonPath("$.branches[2].total").value(1));
        call("/api/preview/insert-multi", "{\"mode\":\"FIRST\",\"select\":\"" + select + "\",\"branches\":" + branches + "}")
                .andExpect(jsonPath("$.branches[0].total").value(2))
                .andExpect(jsonPath("$.branches[1].total").value(1))
                .andExpect(jsonPath("$.branches[2].total").value(1));
        assertThat(((Number) manager.current().execute("SELECT COUNT(*) FROM D_BIG", 1).rows().get(0).get(0)).intValue()).isZero();
    }

    @Test
    void badInputIsRejected() throws Exception {
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"CHECK\",\"check\":\"AMOUNT > 0) OR (1=1\"}")
                .andExpect(status().isBadRequest());
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"CHECK\",\"check\":\"(DELETE FROM D_ORDERS) IS NULL\"}")
                .andExpect(status().isBadRequest());
        call("/api/preview/constraint", "{\"table\":\"D_ORDERS\",\"kind\":\"UNIQUE\",\"columns\":[\"NOPE\"]}")
                .andExpect(status().isBadRequest());
        call("/api/preview/add-column", "{\"table\":\"D_ORDERS\",\"defaultValue\":\"1 FROM D_ORDERS; DROP TABLE D_ORDERS\"}")
                .andExpect(status().isBadRequest());
        assertThat(orders()).isEqualTo(4);
    }
}
