package dev.sqlvisual.engine;

import org.junit.jupiter.api.Test;

import java.util.Arrays;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** DB마다 다른 실행 계획 출력을 같은 나무 모양(작업·대상·조건·예상 행·비용·읽는 방법)으로 바꾼다. */
class PlanParsersTest {

    private static String row(PlanNode n) {
        return "  ".repeat(n.depth()) + n.operation() + (n.object() == null ? "" : " " + n.object())
                + (n.access() == null ? "" : " [" + n.access() + "]") + (n.detail() == null ? "" : " | " + n.detail())
                + (n.rows() == null ? "" : " rows=" + n.rows()) + (n.cost() == null ? "" : " cost=" + n.cost());
    }

    private static List<String> rows(Plan p) {
        return p.nodes().stream().map(PlanParsersTest::row).toList();
    }

    @Test
    void h2ShowsWhichTablesAreReadInOrderAndWhetherByFullScanOrIndex() {
        String text = """
                SELECT
                    "C"."CITY",
                    COUNT(*)
                FROM "PUBLIC"."O"
                    /* PUBLIC.O.tableScan */
                    /* WHERE O.AMT > CAST(1E+1 AS DECFLOAT)
                    */
                INNER JOIN "PUBLIC"."C"
                    /* PUBLIC.PRIMARY_KEY_43: CID = O.CID */
                    ON 1=1
                WHERE ("O"."AMT" > CAST(1E+1 AS DECFLOAT))
                    AND ("O"."CID" = "C"."CID")
                GROUP BY "C"."CITY"
                ORDER BY 2""";
        Plan p = PlanParsers.h2(text);
        assertThat(rows(p)).containsExactly(
                "SELECT",
                "  테이블 전체 읽기 O [FULL]",
                "  INNER JOIN · 인덱스로 찾기 C [INDEX] | PRIMARY_KEY_43: CID = O.CID");
        assertThat(p.text()).isEqualTo(text);
        assertThat(p.costs()).isFalse();
        assertThat(p.estimates()).isFalse();
        assertThat(p.nodes().get(1).parent()).isEqualTo(0);
    }

    @Test
    void h2IndexWithoutConditionInlineViewsAndSubqueries() {
        Plan derived = PlanParsers.h2("""
                SELECT
                    "V"."CID"
                FROM (
                    SELECT
                        "CID",
                        MAX("AMT") AS "M"
                    FROM "PUBLIC"."O"
                    GROUP BY "CID"
                ) "V"
                    /* SELECT
                        CID,
                        MAX(AMT) AS M
                    FROM PUBLIC.O
                        /* PUBLIC.O_CID */
                    GROUP BY CID
                    /* group sorted */
                     */
                INNER JOIN "PUBLIC"."C"
                    /* PUBLIC.PRIMARY_KEY_43: CID = V.CID */
                    ON 1=1
                WHERE "V"."CID" = "C"."CID\"""");
        assertThat(rows(derived)).containsExactly(
                "SELECT",
                "    인덱스 전체 읽기 O [INDEX] | O_CID",
                "  INNER JOIN · 인덱스로 찾기 C [INDEX] | PRIMARY_KEY_43: CID = V.CID");
        Plan sub = PlanParsers.h2("""
                SELECT
                    "PUBLIC"."O"."ID"
                FROM "PUBLIC"."O"
                    /* PUBLIC.O.tableScan */
                WHERE "ID" IN(    SELECT DISTINCT
                        1
                    FROM "PUBLIC"."C"
                        /* PUBLIC.PRIMARY_KEY_43 */)""");
        assertThat(rows(sub)).containsExactly("SELECT", "  테이블 전체 읽기 O [FULL]", "    인덱스 전체 읽기 C [INDEX] | PRIMARY_KEY_43");
        Plan delete = PlanParsers.h2("""
                DELETE FROM "PUBLIC"."O"
                    /* PUBLIC.PRIMARY_KEY_4: ID = CAST(5 AS DECFLOAT) */
                WHERE "ID" = CAST(5 AS DECFLOAT)""");
        assertThat(rows(delete)).containsExactly("DELETE", "  인덱스로 찾기 O [INDEX] | PRIMARY_KEY_4: ID = CAST(5 AS DECFLOAT)");
        // MERGE: 바꿀 테이블과 USING으로 읽는 테이블 둘 다
        Plan merge = PlanParsers.h2("""
                MERGE INTO "PUBLIC"."P_ORDERS" "T"
                    /* PUBLIC.PRIMARY_KEY_A */
                USING "PUBLIC"."P_CUSTOMERS" "S"
                    /* PUBLIC.PRIMARY_KEY_3 */
                ON ("T"."CUSTOMER_ID" = "S"."CUSTOMER_ID")
                WHEN MATCHED THEN UPDATE
                SET
                    "AMOUNT" = 0""");
        assertThat(rows(merge)).containsExactly("MERGE", "  인덱스 전체 읽기 P_ORDERS [INDEX] | PRIMARY_KEY_A",
                "  USING · 인덱스 전체 읽기 P_CUSTOMERS [INDEX] | PRIMARY_KEY_3");
    }

    @Test
    void duckDbTreeWithEstimatesAndNoisyProjectionsFolded() {
        String json = """
                [{"name": "PROJECTION", "children": [{"name": "ORDER_BY", "children": [{"name": "PROJECTION", "children": [{"name": "PERFECT_HASH_GROUP_BY", "children": [{"name": "HASH_JOIN", "children": [{"name": "SEQ_SCAN ", "children": [], "extra_info": {"Table": "o", "Type": "Sequential Scan", "Projections": "cid", "Filters": "amt>10", "Estimated Cardinality": "200"}}, {"name": "INDEX_SCAN ", "children": [], "extra_info": {"Table": "c", "Type": "Index Scan", "Projections": ["cid", "city"], "Estimated Cardinality": "10"}}], "extra_info": {"Join Type": "INNER", "Conditions": "cid = cid", "Estimated Cardinality": "222"}}], "extra_info": {"Groups": "#0", "Aggregates": "count_star()"}}], "extra_info": {"Projections": ["__internal_decompress_string(#0)", "#1"], "Estimated Cardinality": "199"}}], "extra_info": {"Order By": "count_star() ASC"}}], "extra_info": {"Projections": ["#0", "#1"], "Estimated Cardinality": "199"}}]""";
        Plan p = PlanParsers.duckDb(json);
        assertThat(rows(p)).containsExactly(
                "ORDER_BY | 정렬: count_star() ASC",
                "  PERFECT_HASH_GROUP_BY | 묶음: #0 · 집계: count_star()",
                "    HASH_JOIN | 조인: INNER · 조인 조건: cid = cid rows=222",
                "      SEQ_SCAN o [FULL] | 조건: amt>10 rows=200",
                "      INDEX_SCAN c [INDEX] rows=10");
        assertThat(p.estimates()).isTrue();
        assertThat(p.costs()).isFalse();
        assertThat(p.nodes().get(3).parent()).isEqualTo(p.nodes().get(2).id());
    }

    @Test
    void oracleRowsBecomeTheTreeWithCostAndPredicates() {
        // ID, PARENT_ID, DEPTH, OPERATION, OPTIONS, OBJECT_NAME, COST, CARDINALITY, ACCESS_PREDICATES, FILTER_PREDICATES
        List<List<Object>> table = List.of(
                Arrays.asList(0L, null, 0L, "SELECT STATEMENT", null, null, 7L, 4L, null, null),
                Arrays.asList(1L, 0L, 1L, "HASH JOIN", null, null, 7L, 4L, "\"O\".\"CID\"=\"C\".\"CID\"", null),
                Arrays.asList(2L, 1L, 2L, "TABLE ACCESS", "FULL", "ORDERS", 3L, 4L, null, "\"O\".\"AMT\">10"),
                Arrays.asList(3L, 1L, 2L, "TABLE ACCESS", "BY INDEX ROWID", "CUSTOMERS", 2L, 3L, null, null),
                Arrays.asList(4L, 3L, 3L, "INDEX", "UNIQUE SCAN", "PK_CUSTOMERS", 1L, 1L, "\"C\".\"CID\"='C1'", null));
        Plan p = PlanParsers.oracle(table);
        assertThat(rows(p)).containsExactly(
                "SELECT STATEMENT rows=4 cost=7",
                "  HASH JOIN | 찾는 조건: \"O\".\"CID\"=\"C\".\"CID\" rows=4 cost=7",
                "    TABLE ACCESS FULL ORDERS [FULL] | 거르는 조건: \"O\".\"AMT\">10 rows=4 cost=3",
                "    TABLE ACCESS BY INDEX ROWID CUSTOMERS [INDEX] rows=3 cost=2",
                "      INDEX UNIQUE SCAN PK_CUSTOMERS [INDEX] | 찾는 조건: \"C\".\"CID\"='C1' rows=1 cost=1");
        assertThat(p.costs()).isTrue();
        assertThat(p.estimates()).isTrue();
        assertThat(p.nodes().get(4).parent()).isEqualTo(3);
    }
}
