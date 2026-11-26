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

    // ── WHERE: 대표 행마다 DB가 조건 통과 여부(keep)를 판정한다 ──

    private String body(String path, String json) throws Exception {
        var response = call(path, json).andReturn().getResponse();
        String text = response.getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        org.assertj.core.api.Assertions.assertThat(response.getStatus()).as(text).isEqualTo(200);
        return text;
    }

    private static boolean truthy(Object v) {
        return Boolean.TRUE.equals(v);
    }

    @Test
    void tableSampleWithoutWhereHasNoKeep() throws Exception {
        call("/api/sample/table", "{\"table\":\"S_ORDERS\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.keep").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void tableSampleJudgesEachRowWithTheCondition() throws Exception {
        String b = body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":\"o.ORDER_NO > 3\"}");
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(b, "$.rows");
        java.util.List<Object> keep = com.jayway.jsonpath.JsonPath.read(b, "$.keep");
        org.assertj.core.api.Assertions.assertThat(rows).hasSize(5);
        org.assertj.core.api.Assertions.assertThat(rows.get(0)).hasSize(2);
        org.assertj.core.api.Assertions.assertThat(keep).hasSize(5);
        for (int i = 0; i < rows.size(); i++) {
            boolean expected = ((Number) rows.get(i).get(0)).intValue() > 3;
            org.assertj.core.api.Assertions.assertThat(truthy(keep.get(i))).as(b).isEqualTo(expected);
        }
    }

    @Test
    void conditionMayCallTheTableByItsName() throws Exception {
        body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"s_orders\",\"where\":\"s_orders.ORDER_NO = 1\"}");
    }

    @Test
    void joinSampleJudgesPairsAndRowsWithoutPartners() throws Exception {
        String b = body("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\","
                + "\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\","
                + "\"leftAlias\":\"o\",\"rightAlias\":\"c\",\"where\":\"c.NAME = 'a'\"}");
        java.util.List<java.util.Map<String, Object>> matched = com.jayway.jsonpath.JsonPath.read(b, "$.matched");
        org.assertj.core.api.Assertions.assertThat(matched).isNotEmpty();
        for (var pair : matched) {
            @SuppressWarnings("unchecked")
            java.util.List<Object> right = (java.util.List<Object>) pair.get("right");
            org.assertj.core.api.Assertions.assertThat(truthy(pair.get("keep"))).as(b).isEqualTo("a".equals(right.get(1)));
        }
        // 짝 없는 주문은 고객 열이 NULL이므로 c.NAME = 'a'에 맞지 않는다.
        java.util.List<Object> leftOnlyKeep = com.jayway.jsonpath.JsonPath.read(b, "$.leftOnlyKeep");
        org.assertj.core.api.Assertions.assertThat(leftOnlyKeep).hasSize(2).allMatch(v -> !truthy(v));
        java.util.List<Object> rightOnlyKeep = com.jayway.jsonpath.JsonPath.read(b, "$.rightOnlyKeep");
        org.assertj.core.api.Assertions.assertThat(rightOnlyKeep).hasSize(1).allMatch(v -> !truthy(v));
    }

    @Test
    void rowsWithoutPartnersAreJudgedWithNullsOnTheOtherSide() throws Exception {
        String b = body("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\","
                + "\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\","
                + "\"leftAlias\":\"o\",\"rightAlias\":\"c\",\"where\":\"c.NAME IS NULL\"}");
        java.util.List<Object> leftOnlyKeep = com.jayway.jsonpath.JsonPath.read(b, "$.leftOnlyKeep");
        org.assertj.core.api.Assertions.assertThat(leftOnlyKeep).hasSize(2).allMatch(SampleApiTest::truthy);
        java.util.List<Object> matchedKeep = com.jayway.jsonpath.JsonPath.read(b, "$.matched[*].keep");
        org.assertj.core.api.Assertions.assertThat(matchedKeep).allMatch(v -> !truthy(v));
        java.util.List<Object> leftOnlyIds = com.jayway.jsonpath.JsonPath.read(b, "$.leftOnly[*][0]");
        org.assertj.core.api.Assertions.assertThat(leftOnlyIds).containsExactlyInAnyOrder(5, 6);
    }

    @Test
    void conditionsThatCouldChangeDataAreNotRunWhileTyping() throws Exception {
        sql("CREATE SEQUENCE IF NOT EXISTS S_SEQ");
        for (String where : new String[] {
                "1=1; DELETE FROM S_ORDERS",
                "o.ORDER_NO IN (SELECT 1 FROM DUAL); DROP TABLE S_ORDERS",
                "S_SEQ.NEXTVAL > 0",
                "NEXT VALUE FOR S_SEQ > 0",
                "CSVWRITE('/tmp/x.csv', 'SELECT 1') > 0",
                "FILE_WRITE('x', '/tmp/x') > 0",
                "DBMS_LOCK.SLEEP(1) IS NULL",
                "1=1) THEN 1 ELSE 0 END FROM DUAL --"}) {
            String json = new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(
                    java.util.Map.of("table", "S_ORDERS", "alias", "o", "where", where));
            call("/api/sample/table", json)
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.error", org.hamcrest.Matchers.startsWith("입력 중에는 미리 실행하지 않는 조건입니다")));
        }
        org.assertj.core.api.Assertions.assertThat(manager.current().execute("SELECT COUNT(*) FROM S_ORDERS", 1).rows())
                .containsExactly(java.util.List.of(6L));
    }

    @Test
    void readOnlySubqueriesAreAllowed() throws Exception {
        body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":"
                + "\"o.CUSTOMER_ID IN (SELECT CUSTOMER_ID FROM S_CUSTOMERS UNION SELECT 'C9' FROM DUAL)\"}");
    }

    @Test
    void lineCommentAtTheEndOfTheConditionDoesNotSwallowTheRest() throws Exception {
        String b = body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":\"o.ORDER_NO > 3 -- 큰 주문\"}");
        java.util.List<Object> keep = com.jayway.jsonpath.JsonPath.read(b, "$.keep");
        org.assertj.core.api.Assertions.assertThat(keep).hasSize(5);
    }

    @Test
    void wordsInsideStringsAreAllowed() throws Exception {
        body("/api/sample/table", "{\"table\":\"S_CUSTOMERS\",\"alias\":\"c\",\"where\":\"c.NAME <> 'delete; drop'\"}");
    }

    @Test
    void unfinishedConditionComesBackAsDatabaseError() throws Exception {
        call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":\"o.ORDER_NO >\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", not(emptyString())));
    }

    @Test
    void aliasMustBeAName() throws Exception {
        call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o WHERE 1=1 --\",\"where\":\"1=1\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("별칭은 이름 형태여야 합니다"));
    }

    // ---- ORDER BY: 대표 행의 순서를 DB가 정한다 ----

    private static java.util.List<Integer> ints(String b, String path) {
        java.util.List<Object> raw = com.jayway.jsonpath.JsonPath.read(b, path);
        return raw.stream().map(v -> v == null ? null : ((Number) v).intValue()).toList();
    }

    @Test
    void tableSampleWithoutOrderByHasNoRank() throws Exception {
        call("/api/sample/table", "{\"table\":\"S_ORDERS\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rank").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void tableSampleRanksRowsWithTheOrderBy() throws Exception {
        String b = body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\","
                + "\"orderBy\":[{\"expr\":\"o.ORDER_NO\",\"dir\":\"DESC\"}]}");
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(b, "$.rows");
        java.util.List<Integer> rank = ints(b, "$.rank");
        org.assertj.core.api.Assertions.assertThat(rows).hasSize(5);
        org.assertj.core.api.Assertions.assertThat(rank).hasSize(5);
        for (int i = 0; i < rows.size(); i++) {
            int no = ((Number) rows.get(i).get(0)).intValue();
            // 앞 5행은 주문 번호 1~5, 내림차순이면 5가 0번째
            org.assertj.core.api.Assertions.assertThat(rank.get(i)).as(b).isEqualTo(5 - no);
        }
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<Object>read(b, "$.keep")).isNull();
    }

    @Test
    void equalSortValuesShareARankAndLaterKeysBreakTies() throws Exception {
        String b = body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\","
                + "\"orderBy\":[{\"expr\":\"o.CUSTOMER_ID\"}]}");
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(b, "$.rows");
        java.util.List<Integer> rank = ints(b, "$.rank");
        java.util.Map<Object, Integer> byCustomer = new java.util.HashMap<>();
        for (int i = 0; i < rows.size(); i++) {
            Integer prev = byCustomer.putIfAbsent(rows.get(i).get(1), rank.get(i));
            if (prev != null) {
                org.assertj.core.api.Assertions.assertThat(rank.get(i)).as(b).isEqualTo(prev);
            }
        }
        String b2 = body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\","
                + "\"orderBy\":[{\"expr\":\"o.CUSTOMER_ID\"},{\"expr\":\"o.ORDER_NO\",\"dir\":\"DESC\"}]}");
        org.assertj.core.api.Assertions.assertThat(new java.util.HashSet<>(ints(b2, "$.rank"))).as(b2).hasSize(5);
    }

    @Test
    void orderByAnAnalyticFunctionIsComputedFirstThenRanked() throws Exception {
        // SELECT ..., ROW_NUMBER() OVER (ORDER BY o.ORDER_NO DESC) AS rn FROM S_ORDERS o ORDER BY rn
        // 정렬 기준의 분석 함수는 따로 계산한 뒤 그 값으로 순위를 매긴다(분석 함수 안에 분석 함수를 넣지 않는다).
        String b = body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":\"o.ORDER_NO > 2\","
                + "\"orderBy\":[{\"expr\":\"ROW_NUMBER() OVER (ORDER BY o.ORDER_NO DESC)\"}],"
                + "\"select\":[\"o.ORDER_NO * 10\"]}");
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(b, "$.rows");
        java.util.List<Integer> rank = ints(b, "$.rank");
        java.util.List<java.util.List<Object>> values = com.jayway.jsonpath.JsonPath.read(b, "$.values");
        org.assertj.core.api.Assertions.assertThat(rows).as(b).hasSize(5);
        for (int i = 0; i < rows.size(); i++) {
            int no = ((Number) rows.get(i).get(0)).intValue();
            org.assertj.core.api.Assertions.assertThat(rank.get(i)).as(b).isEqualTo(5 - no);
            org.assertj.core.api.Assertions.assertThat(((Number) values.get(i).get(0)).intValue()).as(b).isEqualTo(no * 10);
        }
        // 행 열에는 정렬 기준 값이 섞이지 않는다
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.columns"))
                .as(b).containsExactly("ORDER_NO", "CUSTOMER_ID");
    }

    @Test
    void orderByAndWhereTogetherGiveKeepAndRank() throws Exception {
        String b = body("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":\"o.ORDER_NO > 3\","
                + "\"orderBy\":[{\"expr\":\"o.ORDER_NO\"}]}");
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(b, "$.rows");
        java.util.List<Object> keep = com.jayway.jsonpath.JsonPath.read(b, "$.keep");
        java.util.List<Integer> rank = ints(b, "$.rank");
        for (int i = 0; i < rows.size(); i++) {
            int no = ((Number) rows.get(i).get(0)).intValue();
            org.assertj.core.api.Assertions.assertThat(truthy(keep.get(i))).isEqualTo(no > 3);
            org.assertj.core.api.Assertions.assertThat(rank.get(i)).isEqualTo(no - 1);
        }
    }

    @Test
    void joinSampleRanksPairsAndRowsWithoutPartnersOnOneScale() throws Exception {
        // 고객 이름 오름차순, NULL 먼저: 짝 없는 주문(고객 열 NULL)이 맨 앞, 짝 없는 고객 d가 맨 뒤.
        String b = body("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\","
                + "\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\","
                + "\"leftAlias\":\"o\",\"rightAlias\":\"c\","
                + "\"orderBy\":[{\"expr\":\"c.NAME\",\"nulls\":\"FIRST\"}]}");
        java.util.List<java.util.Map<String, Object>> matched = com.jayway.jsonpath.JsonPath.read(b, "$.matched");
        java.util.List<Integer> leftOnlyRank = ints(b, "$.leftOnlyRank");
        java.util.List<Integer> rightOnlyRank = ints(b, "$.rightOnlyRank");
        org.assertj.core.api.Assertions.assertThat(leftOnlyRank).as(b).hasSize(2).containsOnly(0);
        org.assertj.core.api.Assertions.assertThat(rightOnlyRank).as(b).hasSize(1);
        java.util.Map<String, Integer> nameRank = new java.util.TreeMap<>();
        for (var pair : matched) {
            @SuppressWarnings("unchecked")
            String name = (String) ((java.util.List<Object>) pair.get("right")).get(1);
            int r = ((Number) pair.get("rank")).intValue();
            org.assertj.core.api.Assertions.assertThat(r).as(b).isGreaterThan(0).isLessThan(rightOnlyRank.get(0));
            Integer prev = nameRank.putIfAbsent(name, r);
            if (prev != null) {
                org.assertj.core.api.Assertions.assertThat(r).isEqualTo(prev);
            }
        }
        // 이름 순서와 순위 순서가 같다
        org.assertj.core.api.Assertions.assertThat(new java.util.ArrayList<>(nameRank.values())).isSorted();
        // 키 열은 행 값에 섞여 나오지 않는다
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.matched[0].right")).hasSize(2);
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.leftOnly[0]")).hasSize(2);
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<Object>read(b, "$.leftOnlyKeep")).isNull();
    }

    @Test
    void orderByWordsAreCheckedLikeConditions() throws Exception {
        call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"orderBy\":[{\"expr\":\"1); DELETE FROM S_ORDERS --\"}]}")
                .andExpect(status().isBadRequest());
        call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"orderBy\":[{\"expr\":\"ORDER_NO\",\"dir\":\"DESC; DROP\"}]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("정렬 방향은 ASC나 DESC여야 합니다"));
        call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"orderBy\":[{\"expr\":\"ORDER_NO\",\"nulls\":\"MIDDLE\"}]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("NULLS 뒤에는 FIRST나 LAST여야 합니다"));
        call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"orderBy\":[{\"expr\":\" \"}]}")
                .andExpect(status().isBadRequest());
        org.assertj.core.api.Assertions.assertThat(manager.current().execute("SELECT COUNT(*) FROM S_ORDERS", 1).rows().get(0).get(0).toString()).isEqualTo("6");
    }

    // ---- SELECT 결과 컬럼: DB가 대표 행마다 계산한 값 ----

    @Test
    void tableSampleWithoutSelectHasNoValues() throws Exception {
        call("/api/sample/table", "{\"table\":\"S_ORDERS\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.values").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void tableSampleComputesSelectExpressionsForTheSameRows() throws Exception {
        String body = call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":\"o\","
                + "\"select\":[\"o.ORDER_NO * 10\",\"CASE WHEN o.CUSTOMER_ID IS NULL THEN 'none' ELSE o.CUSTOMER_ID END\"]}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.columns", contains("ORDER_NO", "CUSTOMER_ID")))
                .andExpect(jsonPath("$.values", hasSize(5)))
                .andReturn().getResponse().getContentAsString();
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(body, "$.rows");
        java.util.List<java.util.List<Object>> values = com.jayway.jsonpath.JsonPath.read(body, "$.values");
        for (int i = 0; i < rows.size(); i++) {
            org.assertj.core.api.Assertions.assertThat(((Number) values.get(i).get(0)).intValue())
                    .isEqualTo(((Number) rows.get(i).get(0)).intValue() * 10);
            Object customer = rows.get(i).get(1);
            org.assertj.core.api.Assertions.assertThat(values.get(i).get(1)).isEqualTo(customer == null ? "none" : customer);
        }
    }

    @Test
    void selectValuesComeWithWhereAndOrderBy() throws Exception {
        String body = call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"alias\":null,\"where\":\"ORDER_NO > 2\","
                + "\"orderBy\":[{\"expr\":\"ORDER_NO\",\"dir\":\"DESC\"}],\"select\":[\"ORDER_NO + 100\"]}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.keep", hasSize(5)))
                .andExpect(jsonPath("$.rank", hasSize(5)))
                .andExpect(jsonPath("$.values", hasSize(5)))
                .andReturn().getResponse().getContentAsString();
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(body, "$.rows");
        java.util.List<java.util.List<Object>> values = com.jayway.jsonpath.JsonPath.read(body, "$.values");
        for (int i = 0; i < rows.size(); i++) {
            org.assertj.core.api.Assertions.assertThat(((Number) values.get(i).get(0)).intValue())
                    .isEqualTo(((Number) rows.get(i).get(0)).intValue() + 100);
        }
    }

    @Test
    void joinSampleComputesSelectExpressionsForPairsAndRowsWithoutPartners() throws Exception {
        String body = call("/api/sample/join", "{\"left\":\"S_ORDERS\",\"right\":\"S_CUSTOMERS\","
                + "\"leftColumn\":\"CUSTOMER_ID\",\"rightColumn\":\"CUSTOMER_ID\",\"leftAlias\":\"o\",\"rightAlias\":\"c\","
                + "\"select\":[\"o.ORDER_NO\",\"NVL(c.NAME, '-')\"]}")
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        java.util.List<java.util.Map<String, Object>> matched = com.jayway.jsonpath.JsonPath.read(body, "$.matched");
        org.assertj.core.api.Assertions.assertThat(matched).isNotEmpty();
        for (var pair : matched) {
            @SuppressWarnings("unchecked")
            java.util.List<Object> left = (java.util.List<Object>) pair.get("left");
            @SuppressWarnings("unchecked")
            java.util.List<Object> right = (java.util.List<Object>) pair.get("right");
            @SuppressWarnings("unchecked")
            java.util.List<Object> values = (java.util.List<Object>) pair.get("values");
            org.assertj.core.api.Assertions.assertThat(values).containsExactly(left.get(0), right.get(1));
        }
        java.util.List<java.util.List<Object>> leftOnly = com.jayway.jsonpath.JsonPath.read(body, "$.leftOnly");
        java.util.List<java.util.List<Object>> leftOnlyValues = com.jayway.jsonpath.JsonPath.read(body, "$.leftOnlyValues");
        org.assertj.core.api.Assertions.assertThat(leftOnlyValues).hasSize(leftOnly.size());
        for (int i = 0; i < leftOnly.size(); i++) {
            org.assertj.core.api.Assertions.assertThat(leftOnlyValues.get(i).get(1)).isEqualTo("-");
        }
        java.util.List<java.util.List<Object>> rightOnlyValues = com.jayway.jsonpath.JsonPath.read(body, "$.rightOnlyValues");
        org.assertj.core.api.Assertions.assertThat(rightOnlyValues).hasSize(1);
        org.assertj.core.api.Assertions.assertThat(rightOnlyValues.get(0).get(0)).isNull();
        org.assertj.core.api.Assertions.assertThat(rightOnlyValues.get(0).get(1)).isEqualTo("d");
    }

    @Test
    void selectExpressionsAreCheckedLikeConditions() throws Exception {
        call("/api/sample/table", "{\"table\":\"S_ORDERS\",\"select\":[\"(SELECT 1 FROM FINAL TABLE (DELETE FROM S_ORDERS))\"]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(WhereGuard.PREFIX + "DELETE"));
        org.assertj.core.api.Assertions.assertThat(manager.current().execute("SELECT COUNT(*) FROM S_ORDERS", 1).rows().get(0).get(0).toString()).isEqualTo("6");
    }

    // ── JOIN 종류: 사용자가 쓴 ON 조건, CROSS, 세 테이블 이상, 셀프 조인, 인라인 뷰 ──

    private static final String OC = "\"left\":\"S_ORDERS\",\"leftAlias\":\"o\",\"right\":\"S_CUSTOMERS\",\"rightAlias\":\"c\"";

    @Test
    void onConditionWithAndIsJudgedByTheDatabase() throws Exception {
        String b = body("/api/sample/join", "{" + OC + ",\"on\":\"o.CUSTOMER_ID = c.CUSTOMER_ID AND c.NAME <> 'b'\"}");
        java.util.List<Object> names = com.jayway.jsonpath.JsonPath.read(b, "$.matched[*].right[1]");
        org.assertj.core.api.Assertions.assertThat(names).as(b).isNotEmpty().doesNotContain("b");
        // C2 고객의 이름이 b이므로 주문 2는 짝이 없다. 고객 C2도 짝이 없다.
        java.util.List<Object> rightOnly = com.jayway.jsonpath.JsonPath.read(b, "$.rightOnly[*][0]");
        org.assertj.core.api.Assertions.assertThat(rightOnly).as(b).contains("C2");
    }

    @Test
    void nonEqualityConditionPairsEveryRowThatFits() throws Exception {
        String b = body("/api/sample/join", "{" + OC + ",\"on\":\"o.ORDER_NO = 1 AND c.CUSTOMER_ID >= 'C3'\"}");
        java.util.List<java.util.Map<String, java.util.List<Object>>> matched = com.jayway.jsonpath.JsonPath.read(b, "$.matched");
        org.assertj.core.api.Assertions.assertThat(matched).as(b).hasSize(2);
        for (var pair : matched) {
            org.assertj.core.api.Assertions.assertThat(pair.get("left").get(0)).isEqualTo(1);
            org.assertj.core.api.Assertions.assertThat((String) pair.get("right").get(0)).isIn("C3", "C4");
        }
    }

    @Test
    void crossJoinPairsRowsWithoutACondition() throws Exception {
        String b = body("/api/sample/join", "{" + OC + ",\"cross\":true}");
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.matched")).as(b).hasSize(5);
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.leftOnly")).as(b).isEmpty();
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.rightOnly")).as(b).isEmpty();
    }

    @Test
    void crossJoinWithWhereJudgesEachPair() throws Exception {
        String b = body("/api/sample/join", "{" + OC + ",\"cross\":true,\"where\":\"o.CUSTOMER_ID = c.CUSTOMER_ID\"}");
        java.util.List<java.util.Map<String, Object>> matched = com.jayway.jsonpath.JsonPath.read(b, "$.matched");
        for (var pair : matched) {
            @SuppressWarnings("unchecked")
            java.util.List<Object> left = (java.util.List<Object>) pair.get("left");
            @SuppressWarnings("unchecked")
            java.util.List<Object> right = (java.util.List<Object>) pair.get("right");
            org.assertj.core.api.Assertions.assertThat(truthy(pair.get("keep"))).as(b).isEqualTo(java.util.Objects.equals(left.get(1), right.get(0)));
        }
    }

    @Test
    void selfJoinUsesTwoAliasesOfTheSameTable() throws Exception {
        String b = body("/api/sample/join", "{\"left\":\"S_ORDERS\",\"leftAlias\":\"a\",\"right\":\"S_ORDERS\",\"rightAlias\":\"b\","
                + "\"on\":\"a.CUSTOMER_ID = b.CUSTOMER_ID AND a.ORDER_NO < b.ORDER_NO\"}");
        java.util.List<java.util.Map<String, java.util.List<Object>>> matched = com.jayway.jsonpath.JsonPath.read(b, "$.matched");
        org.assertj.core.api.Assertions.assertThat(matched).as(b).hasSize(1);
        org.assertj.core.api.Assertions.assertThat(matched.get(0).get("left").get(0)).isEqualTo(1);
        org.assertj.core.api.Assertions.assertThat(matched.get(0).get("right").get(0)).isEqualTo(4);
    }

    @Test
    void threeTablesJoinTheEarlierResultToTheNextTable() throws Exception {
        sql("DROP TABLE IF EXISTS S_ITEMS");
        sql("CREATE TABLE S_ITEMS(ORDER_NO NUMBER, ITEM VARCHAR2(10))");
        sql("INSERT INTO S_ITEMS VALUES (1,'pen'),(1,'ink'),(3,'cup'),(99,'lost')");
        manager.current().commit();
        String b = body("/api/sample/join", "{\"left\":\"S_ORDERS\",\"leftAlias\":\"o\","
                + "\"prior\":[{\"table\":\"S_CUSTOMERS\",\"alias\":\"c\",\"kind\":\"INNER\",\"on\":\"o.CUSTOMER_ID = c.CUSTOMER_ID\"}],"
                + "\"right\":\"S_ITEMS\",\"rightAlias\":\"i\",\"on\":\"i.ORDER_NO = o.ORDER_NO\",\"where\":\"c.NAME = 'a'\"}");
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<String>read(b, "$.left.table")).isEqualTo("S_ORDERS ⋈ S_CUSTOMERS");
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.left.columns")).hasSize(4);
        java.util.List<java.util.Map<String, Object>> matched = com.jayway.jsonpath.JsonPath.read(b, "$.matched");
        org.assertj.core.api.Assertions.assertThat(matched).as(b).isNotEmpty();
        for (var pair : matched) {
            @SuppressWarnings("unchecked")
            java.util.List<Object> left = (java.util.List<Object>) pair.get("left");
            @SuppressWarnings("unchecked")
            java.util.List<Object> right = (java.util.List<Object>) pair.get("right");
            org.assertj.core.api.Assertions.assertThat(left).hasSize(4);
            org.assertj.core.api.Assertions.assertThat(right.get(0)).isEqualTo(left.get(0));
            org.assertj.core.api.Assertions.assertThat(truthy(pair.get("keep"))).isEqualTo("a".equals(left.get(3)));
        }
        // 고객이 없는 주문(C9, NULL)은 앞 조인(INNER)에서 이미 빠지므로 왼쪽 행이 아니다.
        java.util.List<Object> leftOnly = com.jayway.jsonpath.JsonPath.read(b, "$.leftOnly[*][0]");
        org.assertj.core.api.Assertions.assertThat(leftOnly).as(b).doesNotContain(5, 6);
        java.util.List<Object> rightOnly = com.jayway.jsonpath.JsonPath.read(b, "$.rightOnly[*][1]");
        org.assertj.core.api.Assertions.assertThat(rightOnly).as(b).containsExactly("lost");
    }

    @Test
    void laterItemsNeedAConditionUnlessCross() throws Exception {
        call("/api/sample/join", "{\"left\":\"S_ORDERS\",\"leftAlias\":\"o\",\"prior\":[{\"table\":\"S_CUSTOMERS\",\"alias\":\"c\",\"kind\":\"LEFT\"}],"
                + "\"right\":\"S_ORDERS\",\"rightAlias\":\"p\",\"cross\":true}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("S_CUSTOMERS를 잇는 ON 조건이 없습니다"));
    }

    @Test
    void inlineViewIsSampledLikeATable() throws Exception {
        String b = body("/api/sample/table", "{\"table\":\"v\",\"alias\":\"v\","
                + "\"subquery\":\"SELECT CUSTOMER_ID, COUNT(*) AS N FROM S_ORDERS GROUP BY CUSTOMER_ID\",\"where\":\"v.N > 1\"}");
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<String>read(b, "$.table")).isEqualTo("v");
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<java.util.List<Object>>read(b, "$.columns")).containsExactly("CUSTOMER_ID", "N");
        java.util.List<java.util.List<Object>> rows = com.jayway.jsonpath.JsonPath.read(b, "$.rows");
        java.util.List<Object> keep = com.jayway.jsonpath.JsonPath.read(b, "$.keep");
        for (int i = 0; i < rows.size(); i++) {
            org.assertj.core.api.Assertions.assertThat(truthy(keep.get(i))).as(b).isEqualTo(((Number) rows.get(i).get(1)).intValue() > 1);
        }
    }

    @Test
    void inlineViewCanBeJoined() throws Exception {
        String b = body("/api/sample/join", "{\"left\":\"S_CUSTOMERS\",\"leftAlias\":\"c\",\"right\":\"v\",\"rightAlias\":\"v\","
                + "\"rightSubquery\":\"SELECT CUSTOMER_ID, COUNT(*) AS N FROM S_ORDERS GROUP BY CUSTOMER_ID\","
                + "\"on\":\"v.CUSTOMER_ID = c.CUSTOMER_ID\"}");
        org.assertj.core.api.Assertions.assertThat(com.jayway.jsonpath.JsonPath.<String>read(b, "$.right.table")).isEqualTo("v");
        java.util.List<Object> c1 = com.jayway.jsonpath.JsonPath.read(b, "$.matched[?(@.left[0] == 'C1')].right[1]");
        org.assertj.core.api.Assertions.assertThat(c1).as(b).containsExactly(2);
    }

    @Test
    void subqueryRunsOnItsOwnWithItsRowCount() throws Exception {
        call("/api/sample/subquery", "{\"sql\":\"SELECT CUSTOMER_ID FROM S_CUSTOMERS WHERE NAME IN ('a', 'b') ORDER BY CUSTOMER_ID\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.columns", contains("CUSTOMER_ID")))
                .andExpect(jsonPath("$.rows[*][0]", contains("C1", "C2")))
                .andExpect(jsonPath("$.total").value(2));
    }

    @Test
    void wholeStatementWithTwoColumnsOfTheSameNameStillRuns() throws Exception {
        // SELECT *로 두 테이블을 이으면 CUSTOMER_ID가 두 번 나온다. DB는 그대로 실행하지만, 감싸서 실행하면 이름이 겹쳐 거절한다.
        call("/api/sample/subquery", "{\"sql\":\"SELECT * FROM S_ORDERS o JOIN S_CUSTOMERS c ON c.CUSTOMER_ID = o.CUSTOMER_ID ORDER BY o.ORDER_NO\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.columns", contains("ORDER_NO", "CUSTOMER_ID", "CUSTOMER_ID", "NAME")))
                .andExpect(jsonPath("$.rows[*][0]", contains(1, 2, 3, 4)))
                .andExpect(jsonPath("$.total").value(4));
        // 틀린 문장이면 감싸지 않은 문장의 DB 오류를 그대로 보여 준다
        call("/api/sample/subquery", "{\"sql\":\"SELECT * FROM S_ORDERS o JOIN S_CUSTOMERS c ON c.NOPE = o.CUSTOMER_ID\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", org.hamcrest.Matchers.containsStringIgnoringCase("NOPE")));
    }

    @Test
    void subqueryMustBeAReadOnlyQuery() throws Exception {
        call("/api/sample/subquery", "{\"sql\":\"SELECT 1 FROM FINAL TABLE (DELETE FROM S_ORDERS)\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(WhereGuard.PREFIX + "DELETE"));
        call("/api/sample/subquery", "{\"sql\":\"1) UNION ALL (SELECT 1 FROM DUAL\"}")
                .andExpect(status().isBadRequest());
        call("/api/sample/subquery", "{\"sql\":\"SHOW TABLES\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("서브쿼리는 SELECT, WITH, VALUES 같은 조회여야 합니다"));
        org.assertj.core.api.Assertions.assertThat(manager.current().execute("SELECT COUNT(*) FROM S_ORDERS", 1).rows().get(0).get(0).toString()).isEqualTo("6");
    }

    @Test
    void chunkModeReadsTheChosenThousandRowsAndCountsTheWholeTable() throws Exception {
        manager.current().execute("DROP TABLE IF EXISTS S_BIG", 10);
        manager.current().execute("CREATE TABLE S_BIG(ID NUMBER, V NUMBER)", 10);
        manager.current().execute("INSERT INTO S_BIG SELECT X, MOD(X, 3) FROM SYSTEM_RANGE(1, 2500)", 10);
        manager.current().commit();
        mvc.perform(post("/api/sample/table?chunk=1").contentType(MediaType.APPLICATION_JSON).content("{\"table\":\"S_BIG\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows.length()").value(1000))
                .andExpect(jsonPath("$.rows[0][0]").value(1001))
                .andExpect(jsonPath("$.chunk.index").value(1))
                .andExpect(jsonPath("$.chunk.size").value(1000))
                .andExpect(jsonPath("$.chunk.total").value(2500));
        mvc.perform(post("/api/sample/table?chunk=2").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"table\":\"S_BIG\",\"where\":\"V = 0\",\"alias\":\"b\"}"))
                .andExpect(jsonPath("$.rows.length()").value(500))
                .andExpect(jsonPath("$.keep.length()").value(500));
        mvc.perform(post("/api/sample/group?chunk=0").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"left\":\"S_BIG\",\"groupBy\":[\"V\"],\"aggregates\":[\"COUNT(*)\"]}"))
                .andExpect(jsonPath("$.groups[0].size").value(334));
        mvc.perform(post("/api/sample/table").contentType(MediaType.APPLICATION_JSON).content("{\"table\":\"S_BIG\"}"))
                .andExpect(jsonPath("$.rows.length()").value(5))
                .andExpect(jsonPath("$.chunk").doesNotExist());
        mvc.perform(post("/api/sample/table?chunk=-1").contentType(MediaType.APPLICATION_JSON).content("{\"table\":\"S_BIG\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void finalResultInChunkModeReadsOnlyTheChunkOfTheFirstTable() throws Exception {
        manager.current().execute("DROP TABLE IF EXISTS S_BIG", 10);
        manager.current().execute("CREATE TABLE S_BIG(ID NUMBER, V NUMBER)", 10);
        manager.current().execute("INSERT INTO S_BIG SELECT X, MOD(X, 3) FROM SYSTEM_RANGE(1, 2500)", 10);
        manager.current().commit();
        String grouped = "SELECT b.V, COUNT(*) AS N FROM S_BIG b GROUP BY b.V ORDER BY b.V";
        int at = grouped.indexOf("S_BIG");
        // 1,001~2,000행: V가 2인 행이 334개
        mvc.perform(post("/api/sample/subquery?chunk=1").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sql\":\"" + grouped + "\",\"head\":{\"start\":" + at + ",\"end\":" + (at + 5) + ",\"alias\":true}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3))
                .andExpect(jsonPath("$.rows[2][1]").value(334))
                .andExpect(jsonPath("$.chunk.index").value(1))
                .andExpect(jsonPath("$.chunk.total").value(2500));
        // 별칭 없이 테이블 이름으로 부르는 문장도 그대로 돈다
        String plain = "SELECT COUNT(*) FROM s_big WHERE s_big.V = 2";
        int p = plain.indexOf("s_big");
        mvc.perform(post("/api/sample/subquery?chunk=0").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sql\":\"" + plain + "\",\"head\":{\"start\":" + p + ",\"end\":" + (p + 5) + ",\"alias\":false}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows[0][0]").value(333));
        // 구간이 없으면 전체로
        mvc.perform(post("/api/sample/subquery").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sql\":\"" + plain + "\",\"head\":{\"start\":" + p + ",\"end\":" + (p + 5) + ",\"alias\":false}}"))
                .andExpect(jsonPath("$.rows[0][0]").value(833))
                .andExpect(jsonPath("$.chunk").doesNotExist());
        // 첫 테이블 자리가 테이블 이름이 아니면 거절
        mvc.perform(post("/api/sample/subquery?chunk=0").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sql\":\"" + plain + "\",\"head\":{\"start\":7,\"end\":12,\"alias\":false}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("구간으로 나눌 첫 테이블을 찾지 못했습니다"));
    }

    @Test
    void subqueryCanAskForMoreRowsUpToFifty() throws Exception {
        call("/api/sample/subquery", "{\"sql\":\"SELECT X FROM SYSTEM_RANGE(1, 100)\",\"rows\":30}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows.length()").value(30))
                .andExpect(jsonPath("$.total").value(100));
        call("/api/sample/subquery", "{\"sql\":\"SELECT X FROM SYSTEM_RANGE(1, 100)\",\"rows\":500}")
                .andExpect(jsonPath("$.rows.length()").value(50));
        call("/api/sample/subquery", "{\"sql\":\"SELECT X FROM SYSTEM_RANGE(1, 100)\"}")
                .andExpect(jsonPath("$.rows.length()").value(6));
    }

    @Test
    void readOnlyStatementsNotStartingWithSelectRunAsTheFinalResult() throws Exception {
        call("/api/sample/subquery", "{\"sql\":\"VALUES (1, 'a'), (2, 'b'), (3, 'c')\"}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3));
        call("/api/sample/subquery", "{\"sql\":\"(SELECT CUSTOMER_ID FROM S_CUSTOMERS)\"}")
                .andExpect(status().isOk());
    }

    @Test
    void correlatedSubqueryCannotRunAlone() throws Exception {
        call("/api/sample/subquery", "{\"sql\":\"SELECT 1 FROM S_ORDERS o WHERE o.CUSTOMER_ID = c.CUSTOMER_ID\"}")
                .andExpect(status().isBadRequest());
    }
}
