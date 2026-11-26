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

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** GROUP BY: 같은 값끼리 모인 그룹과, 그룹마다 대표 행과 DB가 전체 데이터로 계산한 집계 값. */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class GroupApiTest {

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
        sql("INSERT INTO S_ORDERS VALUES (1,'C1'),(2,'C2'),(3,'C3'),(4,'C1'),(5,'C9'),(6,NULL),(7,'C1')");
        manager.current().commit();
    }

    private ResultActions call(String json) throws Exception {
        return mvc.perform(post("/api/sample/group").contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private String body(String json) throws Exception {
        var response = call(json).andReturn().getResponse();
        String text = response.getContentAsString(StandardCharsets.UTF_8);
        assertThat(response.getStatus()).as(text).isEqualTo(200);
        return text;
    }

    private static final String ORDERS = "\"left\":\"S_ORDERS\",\"leftAlias\":\"o\"";

    private static List<Map<String, Object>> groups(String b) {
        return JsonPath.read(b, "$.groups");
    }

    private static int num(Object v) {
        return ((Number) v).intValue();
    }

    @SuppressWarnings("unchecked")
    private static List<Object> flags(String b, String field) {
        return groups(b).stream().map(g -> g.get(field)).toList();
    }

    @Test
    void distinctOverGroupsMarksGroupsWithTheSameResult() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],\"distinctOn\":[\"COUNT(*)\"]}");
        assertThat(flags(b, "duplicate")).as(b).containsExactly(false, false, true, true);
        assertThat(JsonPath.<Integer>read(b, "$.survivors")).isEqualTo(2);
        assertThat(JsonPath.<Integer>read(b, "$.finalGroups")).isEqualTo(2);
    }

    @Test
    void limitAfterGroupingCutsTheSortedGroups() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],\"limit\":{\"count\":2,\"offset\":0}}");
        assertThat(flags(b, "cut")).as(b).containsExactly(false, false, true, true);
        assertThat(JsonPath.<Integer>read(b, "$.survivors")).isEqualTo(5);
        assertThat(JsonPath.<Integer>read(b, "$.finalGroups")).isEqualTo(2);

        String d = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],\"distinctOn\":[\"COUNT(*)\"],"
                + "\"limit\":{\"count\":1,\"offset\":0}}");
        assertThat(flags(d, "cut")).as(d).containsExactly(false, true, null, null);
        assertThat(JsonPath.<Integer>read(d, "$.finalGroups")).isEqualTo(1);

        String p = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],\"limit\":{\"count\":50,\"offset\":0,\"percent\":true}}");
        assertThat(flags(p, "cut")).as(p).containsExactly(false, false, false, true);
        assertThat(JsonPath.<Integer>read(p, "$.finalGroups")).isEqualTo(3);

        String t = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],"
                + "\"orderBy\":[{\"expr\":\"COUNT(*)\",\"dir\":\"DESC\"}],\"limit\":{\"count\":2,\"offset\":0,\"ties\":true}}");
        assertThat(flags(t, "cut")).as(t).containsExactly(false, false, false, false);
    }

    @Test
    void windowFunctionsAreComputedOverTheGroupedRows() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],"
                + "\"windows\":[\"RANK() OVER (ORDER BY COUNT(*) DESC)\"]}");
        assertThat(groups(b).stream().map(g -> ((List<Object>) g.get("windowValues")).get(0)).map(GroupApiTest::num).toList())
                .as(b).containsExactly(1, 2, 2, 2);
    }

    @Test
    @SuppressWarnings("unchecked")
    void distinctWithAWindowFunctionComputesItPerRowThenMergesEqualRows() throws Exception {
        // SELECT DISTINCT o.CUSTOMER_ID, COUNT(*) OVER (PARTITION BY o.CUSTOMER_ID) FROM S_ORDERS o
        String key = "\"groupBy\":[\"o.CUSTOMER_ID\",\"COUNT(*) OVER (PARTITION BY o.CUSTOMER_ID)\"],\"aggregates\":[]";
        String b = body("{" + ORDERS + "," + key + "}");
        assertThat(JsonPath.<Integer>read(b, "$.totalGroups")).as(b).isEqualTo(5);
        Map<String, Object> c1 = groups(b).get(0);
        assertThat(((List<Object>) c1.get("keys")).get(0)).as(b).isEqualTo("C1");
        assertThat(num(((List<Object>) c1.get("keys")).get(1))).isEqualTo(3);
        assertThat(num(c1.get("size"))).isEqualTo(3);
        assertThat((List<?>) c1.get("members")).as(b).hasSize(3);

        // 행마다 값이 다른 분석 함수면 합쳐지는 행이 없다
        String r = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\",\"ROW_NUMBER() OVER (ORDER BY o.ORDER_NO)\"],\"aggregates\":[]}");
        assertThat(JsonPath.<Integer>read(r, "$.totalGroups")).as(r).isEqualTo(7);

        // ORDER BY와 행 개수 제한도 중복을 뺀 결과에 건다
        String l = body("{" + ORDERS + "," + key + ",\"orderBy\":[{\"expr\":\"COUNT(*) OVER (PARTITION BY o.CUSTOMER_ID)\",\"dir\":\"DESC\"}],"
                + "\"limit\":{\"count\":2,\"offset\":0}}");
        assertThat(JsonPath.<Integer>read(l, "$.survivors")).as(l).isEqualTo(5);
        assertThat(JsonPath.<Integer>read(l, "$.finalGroups")).isEqualTo(2);
        assertThat(((List<Object>) groups(l).get(0).get("keys")).get(0)).as(l).isEqualTo("C1");
        assertThat(flags(l, "cut")).as(l).containsExactly(false, false, true, true);
    }

    @Test
    @SuppressWarnings("unchecked")
    void distinctAndOrderByOverGroupsMayUseAnalyticFunctions() throws Exception {
        // SELECT DISTINCT o.CUSTOMER_ID g, COUNT(*) cnt, RANK() OVER (ORDER BY COUNT(*) DESC) rk
        // FROM S_ORDERS o GROUP BY o.CUSTOMER_ID ORDER BY rk, g NULLS FIRST
        String rank = "RANK() OVER (ORDER BY COUNT(*) DESC)";
        String select = "\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],\"windows\":[\"" + rank + "\"],";
        String b = body("{" + ORDERS + "," + select + "\"distinctOn\":[\"o.CUSTOMER_ID\",\"COUNT(*)\",\"" + rank + "\"],"
                + "\"orderBy\":[{\"expr\":\"" + rank + "\"},{\"expr\":\"o.CUSTOMER_ID\",\"nulls\":\"FIRST\"}]}");
        List<Object> first = groups(b).stream().map(g -> ((List<Object>) g.get("keys")).get(0)).toList();
        // 화면에는 앞의 4그룹만 온다(전체 5그룹)
        assertThat(first).as(b).containsExactly("C1", null, "C2", "C3");
        assertThat(JsonPath.<Integer>read(b, "$.totalGroups")).as(b).isEqualTo(5);
        assertThat(flags(b, "duplicate")).as(b).containsExactly(false, false, false, false);
        assertThat(JsonPath.<Integer>read(b, "$.survivors")).as(b).isEqualTo(5);

        // ... ORDER BY rk FETCH FIRST 2 ROWS WITH TIES: 순위 2가 넷이라 모두 남는다
        String t = body("{" + ORDERS + "," + select + "\"orderBy\":[{\"expr\":\"" + rank + "\"}],"
                + "\"limit\":{\"count\":2,\"offset\":0,\"ties\":true}}");
        assertThat(((List<Object>) groups(t).get(0).get("keys")).get(0)).as(t).isEqualTo("C1");
        assertThat(flags(t, "cut")).as(t).containsExactly(false, false, false, false);
        // ... ORDER BY rk, g NULLS FIRST FETCH FIRST 2 ROWS WITH TIES: 모든 기준이 같아야 동률이라 둘만 남는다
        String t2 = body("{" + ORDERS + "," + select + "\"orderBy\":[{\"expr\":\"" + rank + "\"},{\"expr\":\"o.CUSTOMER_ID\",\"nulls\":\"FIRST\"}],"
                + "\"limit\":{\"count\":2,\"offset\":0,\"ties\":true}}");
        assertThat(flags(t2, "cut")).as(t2).containsExactly(false, false, true, true);

        // 분석 함수 값이 같은 그룹은 DISTINCT로 합쳐진다(키를 빼면 COUNT·순위만 남는다)
        String d = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],"
                + "\"windows\":[\"" + rank + "\"],\"distinctOn\":[\"COUNT(*)\",\"" + rank + "\"]}");
        assertThat(flags(d, "duplicate")).as(d).containsExactly(false, false, true, true);
        assertThat(JsonPath.<Integer>read(d, "$.survivors")).as(d).isEqualTo(2);
    }

    @Test
    void aggregatesWithoutGroupByIgnoreOrderByBecauseThereIsOneRow() throws Exception {
        // SELECT COUNT(*) FROM S_ORDERS o ORDER BY o.ORDER_NO: DB는 한 행이라 정렬을 무시하고 받아들인다
        String b = body("{" + ORDERS + ",\"groupBy\":[],\"aggregates\":[\"COUNT(*)\"],\"orderBy\":[{\"expr\":\"o.ORDER_NO * -1\"}]}");
        assertThat(JsonPath.<Integer>read(b, "$.totalGroups")).as(b).isEqualTo(1);
        assertThat(num(groups(b).get(0).get("size"))).as(b).isEqualTo(7);
    }

    @Test
    void aWindowFunctionCannotBeAGroupByKeyWithAggregates() throws Exception {
        call("{" + ORDERS + ",\"groupBy\":[\"ROW_NUMBER() OVER (ORDER BY o.ORDER_NO)\"],\"aggregates\":[\"COUNT(*)\"]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("분석 함수는 GROUP BY 기준으로 쓸 수 없습니다"));
    }

    @Test
    void havingWithoutGroupByOrAggregatesInSelectMakesOneGroup() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[],\"aggregates\":[],\"having\":\"COUNT(*) > 5\"}");
        assertThat(groups(b)).as(b).hasSize(1);
        assertThat(num(groups(b).get(0).get("size"))).isEqualTo(7);
        assertThat(groups(b).get(0).get("keep")).isEqualTo(true);
    }

    @Test
    void biggestGroupsComeFirstWithTheirRowsAndWholeTableTotals() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\",\"SUM(o.ORDER_NO)\"]}");
        assertThat(JsonPath.<Integer>read(b, "$.totalGroups")).as(b).isEqualTo(5);
        assertThat(JsonPath.<List<String>>read(b, "$.keys")).containsExactly("o.CUSTOMER_ID");
        assertThat(JsonPath.<List<String>>read(b, "$.aggregates")).containsExactly("COUNT(*)", "SUM(o.ORDER_NO)");
        assertThat(JsonPath.<List<String>>read(b, "$.left.columns")).containsExactly("ORDER_NO", "CUSTOMER_ID");
        assertThat(JsonPath.<Object>read(b, "$.right")).isNull();
        List<Map<String, Object>> g = groups(b);
        assertThat(g).as(b).hasSize(4);
        Map<String, Object> c1 = g.get(0);
        assertThat((List<Object>) c1.get("keys")).containsExactly("C1");
        assertThat(num(c1.get("size"))).isEqualTo(3);
        assertThat(((List<Object>) c1.get("values")).stream().map(GroupApiTest::num).toList()).containsExactly(3, 12);
        @SuppressWarnings("unchecked")
        List<List<Object>> members = (List<List<Object>>) c1.get("members");
        assertThat(members).hasSize(GroupService.MEMBERS);
        assertThat(members).allSatisfy(row -> assertThat(row.get(1)).isEqualTo("C1"));
        assertThat(c1.get("keep")).isNull();
    }

    @Test
    void nullKeysFormTheirOwnGroup() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],"
                + "\"orderBy\":[{\"expr\":\"o.CUSTOMER_ID\",\"nulls\":\"FIRST\"}]}");
        Map<String, Object> first = groups(b).get(0);
        List<?> nullKey = (List<?>) first.get("keys");
        assertThat(nullKey).as(b).hasSize(1);
        assertThat(nullKey.get(0)).as(b).isNull();
        @SuppressWarnings("unchecked")
        List<List<Object>> members = (List<List<Object>>) first.get("members");
        assertThat(members).hasSize(1);
        assertThat(num(members.get(0).get(0))).isEqualTo(6);
    }

    @Test
    void orderByDecidesWhichGroupsComeFirst() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],"
                + "\"orderBy\":[{\"expr\":\"o.CUSTOMER_ID\",\"dir\":\"DESC\",\"nulls\":\"LAST\"}]}");
        assertThat(groups(b).stream().map(g -> (Object) ((List<?>) g.get("keys")).get(0)).toList()).as(b)
                .containsExactly("C9", "C3", "C2", "C1");
        String b2 = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],"
                + "\"orderBy\":[{\"expr\":\"COUNT(*)\",\"dir\":\"DESC\"},{\"expr\":\"o.CUSTOMER_ID\"}]}");
        assertThat(((List<?>) groups(b2).get(0).get("keys")).get(0)).as(b2).isEqualTo("C1");
    }

    @Test
    void whereRunsBeforeGrouping() throws Exception {
        String b = body("{" + ORDERS + ",\"where\":\"o.ORDER_NO > 1\",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"]}");
        Map<String, Object> c1 = groups(b).get(0);
        assertThat((List<Object>) c1.get("keys")).as(b).containsExactly("C1");
        assertThat(num(c1.get("size"))).isEqualTo(2);
    }

    @Test
    void havingMarksWhichGroupsStay() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],\"having\":\"COUNT(*) > 1\"}");
        List<Map<String, Object>> g = groups(b);
        assertThat(g.get(0).get("keep")).as(b).isEqualTo(true);
        assertThat(g.subList(1, g.size())).allSatisfy(x -> assertThat(x.get("keep")).isEqualTo(false));
    }

    @Test
    void aggregatesWithoutGroupByMakeOneGroupOfEverything() throws Exception {
        String b = body("{" + ORDERS + ",\"groupBy\":[],\"aggregates\":[\"COUNT(*)\",\"MAX(o.ORDER_NO)\"]}");
        assertThat(JsonPath.<Integer>read(b, "$.totalGroups")).as(b).isEqualTo(1);
        Map<String, Object> all = groups(b).get(0);
        assertThat((List<Object>) all.get("keys")).isEmpty();
        assertThat(((List<Object>) all.get("values")).stream().map(GroupApiTest::num).toList()).containsExactly(7, 7);
        assertThat(num(all.get("size"))).isEqualTo(7);
        assertThat((List<?>) all.get("members")).hasSize(GroupService.MEMBERS);
    }

    @Test
    void groupsOverAJoinUseTheJoinKind() throws Exception {
        String join = "\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\",\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\","
                + "\"leftAlias\":\"o\",\"rightAlias\":\"c\",\"groupBy\":[\"c.NAME\"],\"aggregates\":[\"COUNT(*)\"]";
        String inner = body("{" + join + ",\"joinKind\":\"INNER\"}");
        assertThat(JsonPath.<Integer>read(inner, "$.totalGroups")).as(inner).isEqualTo(3);
        assertThat(JsonPath.<List<String>>read(inner, "$.right.columns")).containsExactly("CUSTOMER_ID", "NAME");
        Map<String, Object> a = groups(inner).get(0);
        assertThat((List<Object>) a.get("keys")).containsExactly("a");
        @SuppressWarnings("unchecked")
        List<List<Object>> members = (List<List<Object>>) a.get("members");
        assertThat(members).allSatisfy(row -> {
            assertThat(row).hasSize(4);
            assertThat(row.get(3)).isEqualTo("a");
        });
        String left = body("{" + join + ",\"joinKind\":\"LEFT\"}");
        assertThat(JsonPath.<Integer>read(left, "$.totalGroups")).as(left).isEqualTo(4);
        assertThat(groups(left).stream().anyMatch(g -> ((List<?>) g.get("keys")).get(0) == null && num(g.get("size")) == 2)).as(left).isTrue();
    }

    @Test
    void everyPieceIsCheckedAndDatabaseErrorsAreShown() throws Exception {
        call("{" + ORDERS + ",\"groupBy\":[\"1); DELETE FROM S_ORDERS --\"],\"aggregates\":[]}").andExpect(status().isBadRequest());
        call("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"COUNT(*)\"],\"having\":\"s.NEXTVAL > 0\"}")
                .andExpect(status().isBadRequest());
        call("{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\",\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\","
                + "\"joinKind\":\"SIDEWAYS\",\"groupBy\":[\"1\"],\"aggregates\":[]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("조인 종류는 INNER, LEFT, RIGHT, FULL, CROSS 중 하나여야 합니다"));
        call("{" + ORDERS + ",\"groupBy\":[],\"aggregates\":[]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("GROUP BY 기준이나 집계 함수가 필요합니다"));
        // 그룹 기준이 아닌 컬럼을 집계 없이 쓰면 DB가 알려 주는 오류 그대로
        call("{" + ORDERS + ",\"groupBy\":[\"o.CUSTOMER_ID\"],\"aggregates\":[\"o.ORDER_NO\"]}").andExpect(status().isBadRequest());
        assertThat(manager.current().execute("SELECT COUNT(*) FROM S_ORDERS", 1).rows().get(0).get(0).toString()).isEqualTo("7");
    }

    @Test
    void groupsOverAChainOfJoinsWrittenWithOnConditions() throws Exception {
        String b = body("{\"left\":\"S_CUSTOMERS\",\"leftAlias\":\"c\",\"right\":\"S_ORDERS\",\"rightAlias\":\"o\",\"joinKind\":\"LEFT\","
                + "\"on\":\"o.CUSTOMER_ID = c.CUSTOMER_ID AND o.ORDER_NO < 7\",\"groupBy\":[\"c.NAME\"],\"aggregates\":[\"COUNT(o.ORDER_NO)\"],"
                + "\"orderBy\":[{\"expr\":\"c.NAME\"}]}");
        List<Map<String, Object>> g = groups(b);
        assertThat(g).hasSize(4);
        // a(C1): 주문 1, 4 (7은 ON 조건에서 빠진다), d(C4): 0
        assertThat(((List<?>) g.get(0).get("values")).get(0)).as(b).isEqualTo(2);
        assertThat(((List<?>) g.get(3).get("values")).get(0)).as(b).isEqualTo(0);
        assertThat(JsonPath.<List<Object>>read(b, "$.left.columns")).containsExactly("CUSTOMER_ID", "NAME");
        assertThat(JsonPath.<List<Object>>read(b, "$.right.columns")).containsExactly("ORDER_NO", "CUSTOMER_ID");
        @SuppressWarnings("unchecked")
        List<List<Object>> members = (List<List<Object>>) g.get(0).get("members");
        assertThat(members).allMatch(m -> m.size() == 4);
    }

    @Test
    void crossJoinGroupsEveryPair() throws Exception {
        String b = body("{\"left\":\"S_CUSTOMERS\",\"leftAlias\":\"c\",\"right\":\"S_ORDERS\",\"rightAlias\":\"o\",\"cross\":true,"
                + "\"groupBy\":[],\"aggregates\":[\"COUNT(*)\"]}");
        assertThat(((List<?>) groups(b).get(0).get("values")).get(0)).as(b).isEqualTo(28);
    }
}
