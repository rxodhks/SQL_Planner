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

/** 행 개수 제한: 실제 결과의 순서에서 잘리는 경계 근처 행과, 각 행이 남는지·잘리는지·건너뛰는지. */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class LimitApiTest {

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
        sql("DROP TABLE IF EXISTS L_ORDERS");
        sql("DROP TABLE IF EXISTS L_CUSTOMERS");
        sql("CREATE TABLE L_CUSTOMERS(CUSTOMER_ID VARCHAR2(5), NAME VARCHAR2(10))");
        sql("INSERT INTO L_CUSTOMERS VALUES ('C1','a'),('C2','b'),('C3','c')");
        sql("CREATE TABLE L_ORDERS(ORDER_NO NUMBER, CUSTOMER_ID VARCHAR2(5), AMOUNT NUMBER)");
        sql("INSERT INTO L_ORDERS VALUES (1,'C1',30),(2,'C2',10),(3,'C3',50),(4,'C1',20),(5,'C9',40),(6,NULL,60),(7,'C2',70)");
        manager.current().commit();
    }

    private ResultActions call(String json) throws Exception {
        return mvc.perform(post("/api/sample/limit").contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private static List<Map<String, Object>> rows(String body) {
        return JsonPath.read(body, "$.rows");
    }

    private static List<Integer> positions(List<Map<String, Object>> rows) {
        return rows.stream().map(r -> ((Number) r.get("pos")).intValue()).toList();
    }

    private static List<String> states(List<Map<String, Object>> rows) {
        return rows.stream().map(r -> (String) r.get("state")).toList();
    }

    @SuppressWarnings("unchecked")
    private static List<Integer> firstValues(List<Map<String, Object>> rows) {
        return rows.stream().map(r -> ((Number) ((List<Object>) r.get("values")).get(0)).intValue()).toList();
    }

    @Test
    void fetchFirstKeepsTheTopRowsOfTheRealOrderAndCutsTheNext() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\",\"AMOUNT * 2\"],"
                + "\"orderBy\":[{\"expr\":\"AMOUNT\",\"dir\":\"DESC\"}],\"count\":2,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(7))
                .andExpect(jsonPath("$.resultCount").value(2))
                .andExpect(jsonPath("$.sorted").value(org.hamcrest.Matchers.nullValue()))
                .andReturn().getResponse().getContentAsString();
        List<Map<String, Object>> rows = rows(body);
        assertThat(positions(rows)).containsExactly(0, 1, 2, 3);
        assertThat(states(rows)).containsExactly("kept", "kept", "cut", "cut");
        // AMOUNT 70, 60, 50, 40 순서
        assertThat(firstValues(rows)).containsExactly(7, 6, 3, 5);
        @SuppressWarnings("unchecked")
        List<Object> firstRow = (List<Object>) rows.get(0).get("values");
        assertThat(((Number) firstRow.get(1)).intValue()).isEqualTo(140);
    }

    @Test
    void fetchPercentKeepsTheShareTheDatabaseCounts() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],"
                + "\"orderBy\":[{\"expr\":\"AMOUNT\"}],\"count\":30,\"offset\":0,\"syntax\":\"FETCH\",\"percent\":true}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(7))
                .andExpect(jsonPath("$.resultCount").value(3))
                .andReturn().getResponse().getContentAsString();
        List<Map<String, Object>> rows = rows(body);
        assertThat(states(rows)).containsExactly("kept", "kept", "kept", "cut", "cut");
        assertThat(firstValues(rows)).containsExactly(2, 4, 1, 5, 3);
    }

    @Test
    void fetchWithTiesKeepsRowsTiedWithTheLastOne() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],"
                + "\"orderBy\":[{\"expr\":\"COALESCE(CUSTOMER_ID, 'ZZ')\"}],\"count\":1,\"offset\":0,\"syntax\":\"FETCH\",\"ties\":true}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resultCount").value(2))
                .andReturn().getResponse().getContentAsString();
        List<Map<String, Object>> rows = rows(body);
        assertThat(states(rows)).startsWith("kept", "kept", "cut");
    }

    @Test
    void offsetRowsAreSkippedBeforeTheKeptOnes() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],"
                + "\"orderBy\":[{\"expr\":\"ORDER_NO\"}],\"count\":2,\"offset\":3,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resultCount").value(2))
                .andReturn().getResponse().getContentAsString();
        List<Map<String, Object>> rows = rows(body);
        assertThat(positions(rows)).containsExactly(1, 2, 3, 4, 5, 6);
        assertThat(states(rows)).containsExactly("skipped", "skipped", "kept", "kept", "cut", "cut");
        assertThat(firstValues(rows)).containsExactly(2, 3, 4, 5, 6, 7);
    }

    @Test
    void longResultsShowTheStartAndTheCutWithAGap() throws Exception {
        sql("INSERT INTO L_ORDERS SELECT ORDER_NO + 10, CUSTOMER_ID, AMOUNT FROM L_ORDERS");
        manager.current().commit();
        String body = call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],"
                + "\"orderBy\":[{\"expr\":\"ORDER_NO\"}],\"count\":10,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(14))
                .andExpect(jsonPath("$.resultCount").value(10))
                .andReturn().getResponse().getContentAsString();
        List<Map<String, Object>> rows = rows(body);
        assertThat(positions(rows)).containsExactly(0, 1, 2, 8, 9, 10, 11);
        assertThat(states(rows)).containsExactly("kept", "kept", "kept", "kept", "kept", "cut", "cut");
    }

    @Test
    void offsetWithoutCountKeepsEverythingAfterIt() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],"
                + "\"orderBy\":[{\"expr\":\"ORDER_NO\"}],\"count\":null,\"offset\":5,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resultCount").value(2))
                .andReturn().getResponse().getContentAsString();
        assertThat(states(rows(body))).containsExactly("skipped", "skipped", "kept", "kept");
        assertThat(positions(rows(body))).containsExactly(3, 4, 5, 6);
    }

    @Test
    void whereAppliesBeforeTheLimit() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"leftAlias\":\"o\",\"where\":\"o.AMOUNT >= 40\",\"select\":[\"o.ORDER_NO\"],"
                + "\"orderBy\":[{\"expr\":\"o.AMOUNT\"}],\"count\":2,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(4))
                .andReturn().getResponse().getContentAsString();
        // 40(5), 50(3) | 60(6), 70(7)
        assertThat(firstValues(rows(body))).containsExactly(5, 3, 6, 7);
        assertThat(states(rows(body))).containsExactly("kept", "kept", "cut", "cut");
    }

    @Test
    void joinedRowsAreLimitedLikeTheRealQuery() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"right\":\"L_CUSTOMERS\",\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\","
                + "\"joinKind\":\"LEFT\",\"leftAlias\":\"o\",\"rightAlias\":\"c\",\"select\":[\"o.ORDER_NO\",\"c.NAME\"],"
                + "\"orderBy\":[{\"expr\":\"o.ORDER_NO\"}],\"count\":5,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(7))
                .andExpect(jsonPath("$.resultCount").value(5))
                .andReturn().getResponse().getContentAsString();
        List<Map<String, Object>> rows = rows(body);
        assertThat(firstValues(rows)).containsExactly(1, 2, 3, 4, 5, 6, 7);
        @SuppressWarnings("unchecked")
        List<Object> fifth = (List<Object>) rows.get(4).get("values");
        assertThat(fifth.get(1)).isNull();
    }

    @Test
    void rownumIsAppliedBeforeOrderBy() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],"
                + "\"orderBy\":[{\"expr\":\"AMOUNT\",\"dir\":\"DESC\"}],\"count\":3,\"offset\":0,\"syntax\":\"ROWNUM\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resultCount").value(3))
                .andReturn().getResponse().getContentAsString();
        List<Map<String, Object>> rows = rows(body);
        // 읽은 순서로 ROWNUM 1, 2, 3이 남고 4, 5는 잘린다.
        assertThat(states(rows)).containsExactly("kept", "kept", "kept", "cut", "cut");
        assertThat(positions(rows)).containsExactly(0, 1, 2, 3, 4);
        List<List<Object>> sorted = JsonPath.read(body, "$.sorted");
        // 남은 3행(AMOUNT 30, 10, 50)을 그 뒤에 정렬한다: 50, 30, 10
        assertThat(sorted.stream().map(r -> ((Number) r.get(0)).intValue()).toList()).containsExactly(3, 1, 2);
    }

    @Test
    void rownumWithoutOrderByHasNoSortedRows() throws Exception {
        call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],\"count\":1,\"offset\":0,\"syntax\":\"ROWNUM\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resultCount").value(1))
                .andExpect(jsonPath("$.sorted").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void expressionsAreCheckedAndNothingChanges() throws Exception {
        call("{\"left\":\"L_ORDERS\",\"select\":[\"(SELECT 1 FROM FINAL TABLE (DELETE FROM L_ORDERS))\"],"
                + "\"count\":1,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(WhereGuard.PREFIX + "DELETE"));
        assertThat(manager.current().execute("SELECT COUNT(*) FROM L_ORDERS", 1).rows().get(0).get(0).toString()).isEqualTo("7");
    }

    @Test
    void badSyntaxOrNegativeNumbersAreRejected() throws Exception {
        call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],\"count\":1,\"offset\":0,\"syntax\":\"TOP\"}")
                .andExpect(status().isBadRequest());
        call("{\"left\":\"L_ORDERS\",\"select\":[\"ORDER_NO\"],\"count\":-1,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isBadRequest());
        call("{\"left\":\"L_ORDERS\",\"select\":[],\"count\":1,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isBadRequest());
    }

    @Test
    void chainsOfJoinsAndInlineViewsAreLimitedLikeTheRealQuery() throws Exception {
        String body = call("{\"left\":\"L_ORDERS\",\"leftAlias\":\"o\","
                + "\"prior\":[{\"table\":\"L_CUSTOMERS\",\"alias\":\"c\",\"kind\":\"INNER\",\"on\":\"o.CUSTOMER_ID = c.CUSTOMER_ID\"}],"
                + "\"right\":\"t\",\"rightAlias\":\"t\",\"rightSubquery\":\"SELECT CUSTOMER_ID, SUM(AMOUNT) AS TOTAL FROM L_ORDERS GROUP BY CUSTOMER_ID\","
                + "\"on\":\"t.CUSTOMER_ID = c.CUSTOMER_ID\",\"joinKind\":\"INNER\",\"select\":[\"o.ORDER_NO\",\"t.TOTAL\"],"
                + "\"orderBy\":[{\"expr\":\"o.ORDER_NO\"}],\"count\":2,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(5))
                .andExpect(jsonPath("$.resultCount").value(2))
                .andReturn().getResponse().getContentAsString();
        assertThat(firstValues(rows(body))).containsExactly(1, 2, 3, 4);
    }
}
