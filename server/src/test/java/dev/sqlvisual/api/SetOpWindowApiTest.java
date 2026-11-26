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
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** WITH, 집합 연산, 분석 함수(OVER), ROLLUP·GROUPING SETS를 DB가 판정하는지. */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class SetOpWindowApiTest {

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
        sql("DROP TABLE IF EXISTS W_ORDERS");
        sql("DROP TABLE IF EXISTS W_CUSTOMERS");
        sql("CREATE TABLE W_CUSTOMERS(CUSTOMER_ID VARCHAR2(5), NAME VARCHAR2(10))");
        sql("INSERT INTO W_CUSTOMERS VALUES ('C1','a'),('C2','b'),('C3','c')");
        sql("CREATE TABLE W_ORDERS(ORDER_NO NUMBER, CUSTOMER_ID VARCHAR2(5), AMOUNT NUMBER)");
        sql("INSERT INTO W_ORDERS VALUES (1,'C1',30),(2,'C2',10),(3,'C3',50),(4,'C1',20),(5,'C9',40),(6,NULL,60),(7,'C2',70)");
        manager.current().commit();
    }

    private ResultActions call(String path, String json) throws Exception {
        return mvc.perform(post(path).contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private String body(String path, String json) throws Exception {
        return call(path, json).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    }

    private long orders() {
        return ((Number) manager.current().execute("SELECT COUNT(*) FROM W_ORDERS", 1).rows().get(0).get(0)).longValue();
    }

    private static final String BIG = "\"with\":\"WITH big AS (SELECT * FROM W_ORDERS WHERE AMOUNT >= 40)\"";

    // ── WITH ──

    @Test
    void withNameIsSampledLikeAnInlineView() throws Exception {
        String b = body("/api/sample/table", "{" + BIG + ",\"table\":\"big\",\"alias\":\"b\",\"subquery\":\"SELECT * FROM big\","
                + "\"where\":\"b.AMOUNT > 50\"}");
        List<List<Object>> rows = JsonPath.read(b, "$.rows");
        List<Object> keep = JsonPath.read(b, "$.keep");
        assertThat(rows).as(b).hasSize(4);
        for (int i = 0; i < rows.size(); i++) {
            int amount = ((Number) rows.get(i).get(2)).intValue();
            assertThat(amount).isGreaterThanOrEqualTo(40);
            assertThat(Boolean.TRUE.equals(keep.get(i))).isEqualTo(amount > 50);
        }
    }

    @Test
    void withNameCanBeJoinedToARealTable() throws Exception {
        String b = body("/api/sample/join", "{" + BIG + ",\"left\":\"big\",\"leftSubquery\":\"SELECT * FROM big\",\"leftAlias\":\"b\","
                + "\"right\":\"W_CUSTOMERS\",\"rightAlias\":\"c\",\"on\":\"b.CUSTOMER_ID = c.CUSTOMER_ID\"}");
        List<Object> matched = JsonPath.read(b, "$.matched[*].left[0]");
        List<Object> leftOnly = JsonPath.read(b, "$.leftOnly[*][0]");
        assertThat(matched).as(b).containsExactlyInAnyOrder(3, 7);
        assertThat(leftOnly).as(b).containsExactlyInAnyOrder(5, 6);
    }

    @Test
    void withNameWorksInSubqueriesGroupsAndLimits() throws Exception {
        call("/api/sample/subquery", "{" + BIG + ",\"sql\":\"SELECT * FROM big\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(4));
        String g = body("/api/sample/group", "{" + BIG + ",\"left\":\"big\",\"leftSubquery\":\"SELECT * FROM big\",\"leftAlias\":\"b\","
                + "\"groupBy\":[],\"aggregates\":[\"SUM(b.AMOUNT)\"]}");
        assertThat(((Number) JsonPath.read(g, "$.groups[0].values[0]")).intValue()).as(g).isEqualTo(220);
        call("/api/sample/limit", "{" + BIG + ",\"left\":\"big\",\"leftSubquery\":\"SELECT * FROM big\",\"leftAlias\":\"b\","
                + "\"select\":[\"b.ORDER_NO\"],\"orderBy\":[{\"expr\":\"b.ORDER_NO\"}],\"count\":2,\"offset\":0,\"syntax\":\"FETCH\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(4))
                .andExpect(jsonPath("$.resultCount").value(2));
    }

    @Test
    void withClauseMustBeReadOnlyAndStartWithWith() throws Exception {
        call("/api/sample/subquery", "{\"with\":\"WITH x AS (SELECT 1 AS A FROM DUAL) DELETE FROM W_ORDERS\",\"sql\":\"SELECT * FROM x\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(WhereGuard.PREFIX + "DELETE"));
        call("/api/sample/subquery", "{\"with\":\"SELECT 1 FROM DUAL\",\"sql\":\"SELECT 1 FROM DUAL\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("WITH 절은 WITH로 시작해야 합니다"));
        assertThat(orders()).isEqualTo(7);
    }

    // ── 집합 연산 ──

    private static Map<Object, Boolean> membership(String body, int branch) {
        List<List<Object>> rows = JsonPath.read(body, "$.branches[" + branch + "].rows");
        List<Boolean> in = JsonPath.read(body, "$.branches[" + branch + "].inResult");
        Map<Object, Boolean> out = new HashMap<>();
        for (int i = 0; i < rows.size(); i++) {
            out.put(Objects.requireNonNullElse(rows.get(i).get(0), "NULL"), in.get(i));
        }
        return out;
    }

    @Test
    void unionKeepsEveryBranchRowAndMergesDuplicates() throws Exception {
        String b = body("/api/sample/setop", "{\"branches\":[\"SELECT CUSTOMER_ID FROM W_ORDERS\",\"SELECT CUSTOMER_ID FROM W_CUSTOMERS\"],"
                + "\"whole\":\"SELECT CUSTOMER_ID FROM W_ORDERS UNION SELECT CUSTOMER_ID FROM W_CUSTOMERS\"}");
        assertThat(((Number) JsonPath.read(b, "$.total")).intValue()).as(b).isEqualTo(5);
        assertThat(((Number) JsonPath.read(b, "$.branches[0].total")).intValue()).isEqualTo(7);
        assertThat(((Number) JsonPath.read(b, "$.branches[1].total")).intValue()).isEqualTo(3);
        assertThat(JsonPath.<List<Boolean>>read(b, "$.branches[0].inResult")).as(b).containsOnly(true);
        assertThat(JsonPath.<List<String>>read(b, "$.columns")).containsExactly("CUSTOMER_ID");
    }

    @Test
    void setOperationWhoseResultHasTwoColumnsOfTheSameName() throws Exception {
        String b = body("/api/sample/setop", "{\"branches\":[\"SELECT CUSTOMER_ID, CUSTOMER_ID FROM W_ORDERS\",\"SELECT CUSTOMER_ID, CUSTOMER_ID FROM W_CUSTOMERS\"],"
                + "\"whole\":\"SELECT CUSTOMER_ID, CUSTOMER_ID FROM W_ORDERS UNION ALL SELECT CUSTOMER_ID, CUSTOMER_ID FROM W_CUSTOMERS\"}");
        assertThat(((Number) JsonPath.read(b, "$.total")).intValue()).as(b).isEqualTo(10);
        assertThat(JsonPath.<List<Object>>read(b, "$.columns")).as(b).hasSize(2);
    }

    @Test
    void resultRowsWidensTheFinalResultUpToFifty() throws Exception {
        String branches = "\"branches\":[\"SELECT CUSTOMER_ID FROM W_ORDERS\",\"SELECT CUSTOMER_ID FROM W_CUSTOMERS\"],"
                + "\"whole\":\"SELECT CUSTOMER_ID FROM W_ORDERS UNION ALL SELECT CUSTOMER_ID FROM W_CUSTOMERS\"";
        String plain = body("/api/sample/setop", "{" + branches + "}");
        assertThat(((Number) JsonPath.read(plain, "$.total")).intValue()).as(plain).isEqualTo(10);
        assertThat(JsonPath.<List<Object>>read(plain, "$.rows")).as(plain).hasSize(SetOpService.RESULT_ROWS);
        String wide = body("/api/sample/setop", "{" + branches + ",\"resultRows\":8}");
        assertThat(JsonPath.<List<Object>>read(wide, "$.rows")).as(wide).hasSize(8);
        // 가지의 앞쪽 행 수는 그대로
        assertThat(JsonPath.<List<Object>>read(wide, "$.branches[0].rows")).as(wide).hasSize(SetOpService.BRANCH_ROWS);
        String capped = body("/api/sample/setop", "{" + branches + ",\"resultRows\":999}");
        assertThat(JsonPath.<List<Object>>read(capped, "$.rows")).as(capped).hasSize(10);
    }

    @Test
    void minusKeepsOnlyFirstBranchRowsMissingFromTheSecond() throws Exception {
        String b = body("/api/sample/setop", "{\"branches\":[\"SELECT CUSTOMER_ID FROM W_ORDERS\",\"SELECT CUSTOMER_ID FROM W_CUSTOMERS\"],"
                + "\"whole\":\"SELECT CUSTOMER_ID FROM W_ORDERS MINUS SELECT CUSTOMER_ID FROM W_CUSTOMERS\"}");
        assertThat(((Number) JsonPath.read(b, "$.total")).intValue()).as(b).isEqualTo(2);
        Map<Object, Boolean> first = membership(b, 0);
        assertThat(first.get("C1")).as(b).isFalse();
        assertThat(first.get("C9")).as(b).isTrue();
        assertThat(membership(b, 1).values()).as(b).containsOnly(false);
    }

    @Test
    void intersectTreatsNullsAsEqual() throws Exception {
        String b = body("/api/sample/setop", "{\"branches\":[\"SELECT CUSTOMER_ID FROM W_ORDERS WHERE ORDER_NO >= 5\","
                + "\"SELECT CUSTOMER_ID FROM W_ORDERS WHERE ORDER_NO = 6\"],"
                + "\"whole\":\"SELECT CUSTOMER_ID FROM W_ORDERS WHERE ORDER_NO >= 5 INTERSECT SELECT CUSTOMER_ID FROM W_ORDERS WHERE ORDER_NO = 6\"}");
        assertThat(((Number) JsonPath.read(b, "$.total")).intValue()).as(b).isEqualTo(1);
        Map<Object, Boolean> first = membership(b, 0);
        assertThat(first).as(b).containsEntry("NULL", true).containsEntry("C9", false).containsEntry("C2", false);
    }

    @Test
    void setOperationErrorsComeFromTheDatabaseAndNothingChanges() throws Exception {
        call("/api/sample/setop", "{\"branches\":[\"SELECT CUSTOMER_ID FROM W_ORDERS\",\"SELECT CUSTOMER_ID, NAME FROM W_CUSTOMERS\"],"
                + "\"whole\":\"SELECT CUSTOMER_ID FROM W_ORDERS UNION SELECT CUSTOMER_ID, NAME FROM W_CUSTOMERS\"}")
                .andExpect(status().isBadRequest());
        call("/api/sample/setop", "{\"branches\":[\"SELECT 1 FROM DUAL\",\"SELECT 1 FROM FINAL TABLE (DELETE FROM W_ORDERS)\"],"
                + "\"whole\":\"SELECT 1 FROM DUAL\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(WhereGuard.PREFIX + "DELETE"));
        call("/api/sample/setop", "{\"branches\":[\"SELECT 1 FROM DUAL\"],\"whole\":\"SELECT 1 FROM DUAL\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("집합 연산은 SELECT가 둘 이상이어야 합니다"));
        assertThat(orders()).isEqualTo(7);
    }

    // ── 분석 함수 ──

    @Test
    void windowValuesAreComputedOverAllRowsAndPartitionsStayTogether() throws Exception {
        String b = body("/api/sample/window", "{\"left\":\"W_ORDERS\",\"leftAlias\":\"o\","
                + "\"select\":[\"o.ORDER_NO\",\"ROW_NUMBER() OVER (PARTITION BY o.CUSTOMER_ID ORDER BY o.AMOUNT DESC)\"],"
                + "\"partitionBy\":[\"o.CUSTOMER_ID\"],\"windowOrder\":[{\"expr\":\"o.AMOUNT\",\"dir\":\"DESC\"}]}");
        assertThat(((Number) JsonPath.read(b, "$.total")).intValue()).as(b).isEqualTo(7);
        assertThat(((Number) JsonPath.read(b, "$.partitions")).intValue()).as(b).isEqualTo(5);
        List<Map<String, List<Object>>> rows = JsonPath.read(b, "$.rows");
        assertThat(rows).hasSize(7);
        List<List<Object>> c1 = rows.stream().filter(r -> "C1".equals(r.get("partition").get(0))).map(r -> r.get("values")).toList();
        assertThat(c1).as(b).containsExactly(List.of(1, 1), List.of(4, 2));
        // 같은 파티션의 행은 붙어 있다.
        List<Object> parts = rows.stream().map(r -> Objects.requireNonNullElse(r.get("partition").get(0), "NULL")).toList();
        for (int i = 2; i < parts.size(); i++) {
            if (parts.get(i).equals(parts.get(i - 2))) {
                assertThat(parts.get(i - 1)).as(parts.toString()).isEqualTo(parts.get(i));
            }
        }
    }

    @Test
    void windowOverEverythingSeesTheWholeTable() throws Exception {
        String b = body("/api/sample/window", "{\"left\":\"W_ORDERS\",\"leftAlias\":\"o\",\"where\":\"o.AMOUNT > 15\","
                + "\"select\":[\"o.ORDER_NO\",\"SUM(o.AMOUNT) OVER ()\"],\"partitionBy\":[],\"windowOrder\":[]}");
        assertThat(((Number) JsonPath.read(b, "$.total")).intValue()).as(b).isEqualTo(6);
        assertThat(JsonPath.<List<Object>>read(b, "$.rows[*].values[1]")).as(b).containsOnly(270);
    }

    @Test
    void windowPartitionMustBeSafe() throws Exception {
        call("/api/sample/window", "{\"left\":\"W_ORDERS\",\"select\":[\"1\"],\"partitionBy\":[\"(DELETE FROM W_ORDERS)\"]}")
                .andExpect(status().isBadRequest());
        assertThat(orders()).isEqualTo(7);
    }

    // ── ROLLUP·GROUPING SETS ──

    @Test
    void rollupAddsATotalRowComputedByTheDatabase() throws Exception {
        String b = body("/api/sample/group", "{\"left\":\"W_ORDERS\",\"leftAlias\":\"o\",\"groupBy\":[\"o.CUSTOMER_ID\"],"
                + "\"aggregates\":[\"SUM(o.AMOUNT)\"],\"groupingSets\":[[0],[]]}");
        List<Map<String, Object>> groups = JsonPath.read(b, "$.groups");
        assertThat(groups).as(b).hasSize(6);
        assertThat(((Number) JsonPath.read(b, "$.totalGroups")).intValue()).isEqualTo(6);
        Map<String, Object> last = groups.get(5);
        assertThat(last.get("rolled")).as(b).isEqualTo(List.of(true));
        assertThat(((Number) ((List<?>) last.get("values")).get(0)).intValue()).isEqualTo(280);
        assertThat(((Number) last.get("size")).intValue()).isEqualTo(7);
        for (Map<String, Object> g : groups.subList(0, 5)) {
            assertThat(g.get("rolled")).as(b).isEqualTo(List.of(false));
        }
    }

    @Test
    void groupingSetsOverAJoinGiveSubtotalsInsideEachKey() throws Exception {
        String b = body("/api/sample/group", "{\"left\":\"W_ORDERS\",\"leftAlias\":\"o\",\"right\":\"W_CUSTOMERS\",\"rightAlias\":\"c\","
                + "\"on\":\"o.CUSTOMER_ID = c.CUSTOMER_ID\",\"joinKind\":\"INNER\",\"groupBy\":[\"c.NAME\",\"o.ORDER_NO\"],"
                + "\"aggregates\":[\"SUM(o.AMOUNT)\"],\"groupingSets\":[[0,1],[0],[]]}");
        List<Map<String, Object>> groups = JsonPath.read(b, "$.groups");
        // a: 주문 1, 4 다음에 a 소계
        assertThat(groups.get(0).get("keys")).as(b).isEqualTo(List.of("a", 1));
        assertThat(groups.get(1).get("keys")).as(b).isEqualTo(List.of("a", 4));
        assertThat(groups.get(2).get("rolled")).as(b).isEqualTo(List.of(false, true));
        assertThat(((Number) ((List<?>) groups.get(2).get("values")).get(0)).intValue()).isEqualTo(50);
        // 9개(상세 5 + 소계 3 + 총계 1)
        assertThat(((Number) JsonPath.read(b, "$.totalGroups")).intValue()).isEqualTo(9);
    }

    @Test
    void groupingSetIndexesAreChecked() throws Exception {
        call("/api/sample/group", "{\"left\":\"W_ORDERS\",\"groupBy\":[\"CUSTOMER_ID\"],\"aggregates\":[],\"groupingSets\":[[3]]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("묶음의 기준 번호가 맞지 않습니다"));
    }
}
