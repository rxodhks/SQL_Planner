package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.file.Path;

import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class RelationApiTest {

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

    @Autowired
    RelationService service;

    private void sql(String s) {
        manager.current().execute(s, 10);
    }

    @BeforeEach
    void setUp() {
        sql("DROP TABLE IF EXISTS EMP");
        sql("DROP TABLE IF EXISTS DEPT");
        sql("DROP TABLE IF EXISTS ORDERS");
        sql("DROP TABLE IF EXISTS CUSTOMERS");
        sql("CREATE TABLE DEPT(DEPTNO NUMBER PRIMARY KEY, DNAME VARCHAR2(10))");
        sql("CREATE TABLE EMP(EMPNO NUMBER PRIMARY KEY, DEPTNO NUMBER REFERENCES DEPT(DEPTNO))");
        sql("CREATE TABLE CUSTOMERS(CUSTOMER_ID VARCHAR2(5), NAME VARCHAR2(10))");
        sql("INSERT INTO CUSTOMERS VALUES ('C1','a'),('C2','b'),('C3','c')");
        sql("CREATE TABLE ORDERS(ORDER_NO NUMBER, CUSTOMER_ID VARCHAR2(5))");
        sql("INSERT INTO ORDERS VALUES (1,'C1'),(2,'C2'),(3,'C3'),(4,'C1')");
        manager.current().commit();
    }

    @AfterEach
    void tearDown() throws Exception {
        java.nio.file.Files.deleteIfExists(dataDir.resolve("relations.json"));
    }

    @Test
    void listsDeclaredAndInferred() throws Exception {
        mvc.perform(get("/api/relations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[?(@.id == 'EMP.DEPTNO->DEPT.DEPTNO')].kind").value("DECLARED"))
                .andExpect(jsonPath("$[?(@.id == 'ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID')].kind").value("INFERRED"))
                .andExpect(jsonPath("$[?(@.id == 'ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID')].matchRate").value(1.0))
                .andExpect(jsonPath("$[?(@.id == 'ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID')].from.table").value("ORDERS"));
    }

    @Test
    void hidingAnInferredRelationSurvivesRestart() throws Exception {
        mvc.perform(delete("/api/relations/ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/relations"))
                .andExpect(jsonPath("$[*].id", not(hasItem("ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID"))));
        RelationService reopened = new RelationService(dataDir.toString(), manager);
        org.assertj.core.api.Assertions.assertThat(reopened.list())
                .noneMatch(r -> r.id().equals("ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID"));
    }

    @Test
    void addAndRemoveManualRelation() throws Exception {
        mvc.perform(post("/api/relations").contentType(MediaType.APPLICATION_JSON).content("""
                        {"from":{"table":"ORDERS","column":"ORDER_NO"},"to":{"table":"DEPT","column":"DEPTNO"}}
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value("ORDERS.ORDER_NO->DEPT.DEPTNO"))
                .andExpect(jsonPath("$.kind").value("MANUAL"));
        mvc.perform(get("/api/relations"))
                .andExpect(jsonPath("$[?(@.id == 'ORDERS.ORDER_NO->DEPT.DEPTNO')].kind").value("MANUAL"));
        mvc.perform(delete("/api/relations/ORDERS.ORDER_NO->DEPT.DEPTNO")).andExpect(status().isOk());
        mvc.perform(get("/api/relations"))
                .andExpect(jsonPath("$[*].id", not(hasItem("ORDERS.ORDER_NO->DEPT.DEPTNO"))));
    }

    @Test
    void manualRelationNeedsExistingColumns() throws Exception {
        mvc.perform(post("/api/relations").contentType(MediaType.APPLICATION_JSON).content("""
                        {"from":{"table":"ORDERS","column":"X"},"to":{"table":"DEPT","column":"DEPTNO"}}
                        """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("ORDERS.X 컬럼이 없습니다"));
    }

    @Test
    void declaredRelationCannotBeDeleted() throws Exception {
        mvc.perform(delete("/api/relations/EMP.DEPTNO->DEPT.DEPTNO"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("DB에 정의된 외래 키는 여기서 지울 수 없습니다"));
    }
}
