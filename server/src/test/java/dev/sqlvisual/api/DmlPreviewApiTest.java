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

/** 데이터 변경 미리보기: INSERT·UPDATE·DELETE를 조회로 바꿔 바뀔 행을 DB에 묻는다. 데이터는 바뀌지 않는다. */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class DmlPreviewApiTest {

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
        return mvc.perform(post("/api/preview/dml").contentType(MediaType.APPLICATION_JSON).content(json));
    }

    private String body(String json) throws Exception {
        var response = call(json).andReturn().getResponse();
        String text = response.getContentAsString(StandardCharsets.UTF_8);
        assertThat(response.getStatus()).as(text).isEqualTo(200);
        return text;
    }

    private long count() {
        return ((Number) manager.current().execute("SELECT COUNT(*) FROM S_ORDERS", 1).rows().get(0).get(0)).longValue();
    }

    private static List<List<Object>> rows(String b, String path) {
        List<List<Object>> raw = JsonPath.read(b, path);
        return raw.stream().map(r -> r.stream().map(v -> v instanceof Number n ? (Object) n.intValue() : v).toList()).toList();
    }

    private void rulesTable() {
        sql("DROP TABLE IF EXISTS S_DEPT");
        sql("CREATE TABLE S_DEPT(DEPT_ID INTEGER PRIMARY KEY, CODE VARCHAR2(5) UNIQUE, NAME VARCHAR2(10) NOT NULL, LOC VARCHAR2(10), "
                + "PAY NUMBER(10,2), OPENED DATE)");
        sql("INSERT INTO S_DEPT VALUES (10, 'A', '영업', '서울', 100, DATE '2020-01-01'), (20, 'B', '개발', NULL, 200, NULL)");
        manager.current().commit();
    }

    private static List<String> problems(String b) {
        return JsonPath.read(b, "$.problems");
    }

    @Test
    void insertThatTheDatabaseWouldRejectNamesTheReasonWithoutRunning() throws Exception {
        rulesTable();
        // 기본 키가 이미 있는 값
        List<String> dup = problems(body("{\"kind\":\"INSERT\",\"table\":\"S_DEPT\",\"values\":[[\"10\",\"'C'\",\"'인사'\",\"NULL\",\"1\",\"NULL\"]]}"));
        assertThat(dup).as(dup.toString()).anyMatch(p -> p.contains("DEPT_ID") && p.contains("겹"));
        // 넣는 행끼리 UNIQUE가 겹침
        List<String> twice = problems(body("{\"kind\":\"INSERT\",\"table\":\"S_DEPT\",\"columns\":[\"DEPT_ID\",\"CODE\",\"NAME\"],"
                + "\"values\":[[\"30\",\"'Z'\",\"'a'\"],[\"40\",\"'Z'\",\"'b'\"]]}"));
        assertThat(twice).as(twice.toString()).anyMatch(p -> p.contains("CODE") && p.contains("겹"));
        // NOT NULL 컬럼에 값을 주지 않음, NULL을 넣음
        List<String> missing = problems(body("{\"kind\":\"INSERT\",\"table\":\"S_DEPT\",\"columns\":[\"DEPT_ID\"],\"values\":[[\"30\"]]}"));
        assertThat(missing).as(missing.toString()).anyMatch(p -> p.contains("NAME") && p.contains("NULL"));
        List<String> nulls = problems(body("{\"kind\":\"INSERT\",\"table\":\"S_DEPT\",\"columns\":[\"DEPT_ID\",\"NAME\"],\"values\":[[\"NULL\",\"'x'\"]]}"));
        assertThat(nulls).as(nulls.toString()).anyMatch(p -> p.contains("DEPT_ID") && p.contains("NULL"));
        // 숫자 자리에 숫자로 바꿀 수 없는 글자
        List<String> type = problems(body("{\"kind\":\"INSERT\",\"table\":\"S_DEPT\",\"columns\":[\"DEPT_ID\",\"NAME\"],\"values\":[[\"'abc'\",\"'x'\"]]}"));
        assertThat(type).as(type.toString()).anyMatch(p -> p.contains("DEPT_ID") && p.contains("숫자"));
        // 문제없는 INSERT는 비어 있다(NULL인 UNIQUE끼리는 겹치지 않는다)
        assertThat(problems(body("{\"kind\":\"INSERT\",\"table\":\"S_DEPT\",\"columns\":[\"DEPT_ID\",\"NAME\"],"
                + "\"values\":[[\"30\",\"'a'\"],[\"40\",\"'b'\"]]}"))).isEmpty();
        // INSERT … SELECT도 같은 규칙: 이미 있는 키를 다시 넣는다
        List<String> fromSelect = problems(body("{\"kind\":\"INSERT\",\"table\":\"S_DEPT\",\"columns\":[\"DEPT_ID\",\"NAME\"],"
                + "\"select\":\"SELECT DEPT_ID, NAME FROM S_DEPT\"}"));
        assertThat(fromSelect).as(fromSelect.toString()).anyMatch(p -> p.contains("DEPT_ID") && p.contains("겹"));
        // 아무것도 바뀌지 않았다
        assertThat(manager.current().execute("SELECT COUNT(*) FROM S_DEPT", 1).rows().get(0).get(0).toString()).isEqualTo("2");
    }

    @Test
    void updateThatTheDatabaseWouldRejectNamesTheReason() throws Exception {
        rulesTable();
        List<String> dup = problems(body("{\"kind\":\"UPDATE\",\"table\":\"S_DEPT\",\"alias\":\"d\",\"where\":\"d.DEPT_ID = 20\","
                + "\"sets\":[{\"column\":\"DEPT_ID\",\"expr\":\"10\"}]}"));
        assertThat(dup).as(dup.toString()).anyMatch(p -> p.contains("DEPT_ID") && p.contains("겹"));
        List<String> nulls = problems(body("{\"kind\":\"UPDATE\",\"table\":\"S_DEPT\",\"sets\":[{\"column\":\"NAME\",\"expr\":\"NULL\"}]}"));
        assertThat(nulls).as(nulls.toString()).anyMatch(p -> p.contains("NAME") && p.contains("NULL"));
        List<String> type = problems(body("{\"kind\":\"UPDATE\",\"table\":\"S_DEPT\",\"sets\":[{\"column\":\"PAY\",\"expr\":\"'abc'\"}]}"));
        assertThat(type).as(type.toString()).anyMatch(p -> p.contains("PAY") && p.contains("숫자"));
        // 키를 서로 바꾸는 UPDATE(10↔20)는 겹치지 않는다
        assertThat(problems(body("{\"kind\":\"UPDATE\",\"table\":\"S_DEPT\",\"alias\":\"d\","
                + "\"sets\":[{\"column\":\"DEPT_ID\",\"expr\":\"30 - d.DEPT_ID\"}]}"))).isEmpty();
    }

    @Test
    void statementTheDatabaseCannotParseIsRejectedBeforePreviewing() throws Exception {
        call("{\"kind\":\"DELETE\",\"table\":\"S_ORDERS\",\"where\":\"ORDER_NO > 5\",\"sql\":\"DELETE FROM S_ORDERS WHERE NOPE > 5\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", org.hamcrest.Matchers.startsWith("실행하면 DB가 오류를 냅니다: ")))
                .andExpect(jsonPath("$.error", org.hamcrest.Matchers.containsStringIgnoringCase("NOPE")));
        assertThat(count()).isEqualTo(7);
        // 해석만 하고 실행하지 않는다
        body("{\"kind\":\"DELETE\",\"table\":\"S_ORDERS\",\"where\":\"ORDER_NO > 5\",\"sql\":\"DELETE FROM S_ORDERS WHERE ORDER_NO > 5\"}");
        assertThat(count()).isEqualTo(7);
    }

    @Test
    void parseOnlyTellsWhetherTheDatabaseAcceptsAStatementWithoutRunningIt() throws Exception {
        var parse = (java.util.function.Function<String, ResultActions>) sql -> {
            try {
                return mvc.perform(post("/api/preview/parse").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sql\":" + new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(sql) + "}"));
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        };
        // 데이터를 바꾸는 단어가 든 SELECT: 실행하지 않고 해석만 한다
        parse.apply("SELECT * FROM S_ORDERS WHERE ORDER_NO = (INSERT INTO S_ORDERS VALUES (9, 'x'))")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", org.hamcrest.Matchers.startsWith("실행하면 DB가 오류를 냅니다: ")));
        parse.apply("DELETE FROM S_ORDERS").andExpect(status().isOk());
        assertThat(count()).isEqualTo(7);
        // 구조를 바꾸는 문장은 해석도 하지 않는다(오라클은 해석만 해도 실행된다)
        parse.apply("DROP TABLE S_ORDERS").andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("해석해 볼 문장은 조회나 INSERT, UPDATE, DELETE, MERGE여야 합니다"));
        assertThat(count()).isEqualTo(7);
    }

    @Test
    void deleteShowsTheRowsTheConditionPicks() throws Exception {
        String b = body("{\"kind\":\"DELETE\",\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":\"o.ORDER_NO > 5\"}");
        assertThat(JsonPath.<List<String>>read(b, "$.columns")).containsExactly("ORDER_NO", "CUSTOMER_ID");
        assertThat(rows(b, "$.before")).as(b).containsExactlyInAnyOrder(java.util.Arrays.asList(6, null), List.of(7, "C1"));
    }

    @Test
    void deleteWithoutAConditionTakesEveryRow() throws Exception {
        String b = body("{\"kind\":\"DELETE\",\"table\":\"S_ORDERS\"}");
        assertThat(JsonPath.<Boolean>read(b, "$.whole")).isTrue();
        assertThat(JsonPath.<Integer>read(b, "$.total")).isEqualTo(7);
        assertThat(rows(b, "$.before")).hasSize(DmlPreviewService.ROWS);
        assertThat(count()).isEqualTo(7);
    }

    @Test
    void updateShowsEachRowBeforeAndAfter() throws Exception {
        String b = body("{\"kind\":\"UPDATE\",\"table\":\"S_ORDERS\",\"alias\":\"o\",\"where\":\"o.ORDER_NO <= 2\","
                + "\"sets\":[{\"column\":\"customer_id\",\"expr\":\"'X' || o.CUSTOMER_ID\"}]}");
        assertThat(JsonPath.<Integer>read(b, "$.total")).as(b).isEqualTo(2);
        assertThat(JsonPath.<Boolean>read(b, "$.whole")).isFalse();
        assertThat(JsonPath.<List<String>>read(b, "$.changed")).containsExactly("CUSTOMER_ID");
        List<List<Object>> before = rows(b, "$.before");
        List<List<Object>> after = rows(b, "$.after");
        assertThat(before).hasSize(2);
        for (int i = 0; i < before.size(); i++) {
            assertThat(after.get(i).get(0)).isEqualTo(before.get(i).get(0));
            assertThat(after.get(i).get(1)).isEqualTo("X" + before.get(i).get(1));
        }
        assertThat(manager.current().execute("SELECT CUSTOMER_ID FROM S_ORDERS WHERE ORDER_NO = 1", 1).rows().get(0).get(0)).isEqualTo("C1");
    }

    @Test
    void insertValuesFillTheNamedColumnsAndLeaveTheRestToDefaults() throws Exception {
        String b = body("{\"kind\":\"INSERT\",\"table\":\"S_ORDERS\",\"columns\":[\"order_no\"],\"values\":[[\"8\"],[\"4 + 5\"]]}");
        assertThat(JsonPath.<Integer>read(b, "$.total")).isEqualTo(2);
        assertThat(JsonPath.<List<String>>read(b, "$.omitted")).containsExactly("CUSTOMER_ID");
        assertThat(rows(b, "$.after")).as(b).containsExactly(java.util.Arrays.asList(8, null), java.util.Arrays.asList(9, null));
        assertThat(rows(b, "$.before")).isEmpty();
        String all = body("{\"kind\":\"INSERT\",\"table\":\"S_ORDERS\",\"values\":[[\"10\",\"'C5'\"]]}");
        assertThat(rows(all, "$.after")).containsExactly(List.of(10, "C5"));
        assertThat(JsonPath.<List<String>>read(all, "$.omitted")).isEmpty();
        assertThat(count()).isEqualTo(7);
    }

    @Test
    void insertFromASelectShowsWhatTheSelectGives() throws Exception {
        String b = body("{\"kind\":\"INSERT\",\"table\":\"S_ORDERS\","
                + "\"select\":\"SELECT ORDER_NO + 100, CUSTOMER_ID FROM S_ORDERS WHERE ORDER_NO < 3 ORDER BY 1\"}");
        assertThat(JsonPath.<Integer>read(b, "$.total")).as(b).isEqualTo(2);
        assertThat(rows(b, "$.after")).containsExactly(List.of(101, "C1"), List.of(102, "C2"));
    }

    @Test
    void problemsAreReportedAndNothingChanges() throws Exception {
        call("{\"kind\":\"MERGE\",\"table\":\"S_ORDERS\"}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("미리보기는 INSERT, UPDATE, DELETE만 됩니다"));
        call("{\"kind\":\"INSERT\",\"table\":\"S_ORDERS\",\"columns\":[\"ORDER_NO\"],\"values\":[[\"1\",\"2\"]]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("값 2개와 컬럼 1개의 수가 다릅니다"));
        call("{\"kind\":\"UPDATE\",\"table\":\"S_ORDERS\",\"sets\":[{\"column\":\"NOPE\",\"expr\":\"1\"}]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("S_ORDERS에 NOPE 컬럼이 없습니다"));
        call("{\"kind\":\"UPDATE\",\"table\":\"S_ORDERS\",\"sets\":[]}")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("SET으로 바꿀 컬럼이 없습니다"));
        call("{\"kind\":\"DELETE\",\"table\":\"S_ORDERS\",\"where\":\"1 = 1); DROP TABLE S_ORDERS; --\"}")
                .andExpect(status().isBadRequest());
        call("{\"kind\":\"UPDATE\",\"table\":\"S_ORDERS\",\"sets\":[{\"column\":\"ORDER_NO\",\"expr\":\"s.NEXTVAL\"}]}")
                .andExpect(status().isBadRequest());
        call("{\"kind\":\"DELETE\",\"table\":\"S_ORDERS\",\"where\":\"nope > 1\"}").andExpect(status().isBadRequest());
        assertThat(count()).isEqualTo(7);
    }
}
