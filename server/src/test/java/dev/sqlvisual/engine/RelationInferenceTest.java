package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

class RelationInferenceTest {

    @TempDir
    Path tmp;

    private JdbcEngine engine;

    @AfterEach
    void tearDown() {
        engine.disconnect();
    }

    private void h2(String... sql) {
        engine = new H2Engine(tmp);
        engine.connect(null);
        for (String s : sql) {
            engine.execute(s, 10);
        }
        engine.commit();
    }

    private static final String[] SHOP = {
            "CREATE TABLE CUSTOMERS(CUSTOMER_ID VARCHAR2(10), NAME VARCHAR2(20))",
            "INSERT INTO CUSTOMERS VALUES ('C01','a'),('C02','b'),('C03','c'),('C04','d'),('C05','e'),"
                    + "('C06','f'),('C07','g'),('C08','h'),('C09','i'),('C10','j')",
            "CREATE TABLE ORDERS(ORDER_ID NUMBER, CUSTOMER_ID VARCHAR2(10), AMOUNT NUMBER)",
            "INSERT INTO ORDERS VALUES (1,'C01',500),(2,'C02',700),(3,'C03',900),(4,'C04',800),(5,'C05',600),"
                    + "(6,'C06',300),(7,'C07',200),(8,'C08',100),(9,'C09',400),(10,'C99',1000),(11,'C01',1100)",
            "CREATE TABLE PRODUCTS(ID NUMBER, TITLE VARCHAR2(20))",
            "INSERT INTO PRODUCTS VALUES (1,'p1'),(2,'p2'),(3,'p3'),(4,'p4'),(5,'p5')",
            "CREATE TABLE ORDER_ITEMS(ORDER_ID NUMBER, PROD NUMBER)",
            "INSERT INTO ORDER_ITEMS VALUES (1,1),(1,2),(2,3),(3,4),(4,5),(5,1)",
    };

    private static String ids(List<Relation> rs) {
        return String.join(" ", rs.stream().map(Relation::id).sorted().toList());
    }

    @Test
    void infersRelationsFromValues() {
        h2(SHOP);
        List<Relation> rs = RelationInference.infer(engine, engine.listTables(), Set.of());
        assertThat(rs).allMatch(r -> r.kind() == Relation.Kind.INFERRED);
        assertThat(ids(rs)).contains("ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID")
                .contains("ORDER_ITEMS.ORDER_ID->ORDERS.ORDER_ID")
                .contains("ORDER_ITEMS.PROD->PRODUCTS.ID");
        Relation cust = rs.stream().filter(r -> r.id().equals("ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID")).findFirst().orElseThrow();
        assertThat(cust.matchRate()).isEqualTo(0.9);
        // AMOUNT 값은 PRODUCTS.ID에 없다. CUSTOMER_ID는 ORDERS에서 중복이라 부모가 될 수 없다.
        assertThat(ids(rs)).doesNotContain("ORDERS.AMOUNT").doesNotContain("->ORDERS.CUSTOMER_ID");
    }

    @Test
    void oneToOneValuesPointToTheTableNamedAfterTheColumn() {
        h2("CREATE TABLE R_CUSTOMERS(CUSTOMER_ID VARCHAR2(5))",
                "INSERT INTO R_CUSTOMERS VALUES ('C01'),('C02'),('C03'),('C04'),('C05'),('C06'),('C07'),('C08'),('C09'),('C10')",
                "CREATE TABLE R_ORDERS(ORDER_ID NUMBER, CUSTOMER_ID VARCHAR2(5))",
                "INSERT INTO R_ORDERS VALUES (1,'C01'),(2,'C02'),(3,'C03'),(4,'C04'),(5,'C05'),(6,'C06'),(7,'C07'),(8,'C08'),(9,'C09'),(10,'C99')");
        assertThat(ids(RelationInference.infer(engine, engine.listTables(), Set.of())))
                .isEqualTo("R_ORDERS.CUSTOMER_ID->R_CUSTOMERS.CUSTOMER_ID");
    }

    @Test
    void smallCountsAreNotMistakenForKeys() {
        h2("CREATE TABLE PRODUCTS(PRODUCT_ID NUMBER, TITLE VARCHAR2(10))",
                "INSERT INTO PRODUCTS VALUES (1,'a'),(2,'b'),(3,'c'),(4,'d')",
                "CREATE TABLE LINES(LINE_NO NUMBER, PRODUCT_ID NUMBER, QTY NUMBER)",
                "INSERT INTO LINES VALUES (10,1,1),(11,2,2),(12,3,3),(13,4,1)");
        List<Relation> rs = RelationInference.infer(engine, engine.listTables(), Set.of());
        assertThat(ids(rs)).isEqualTo("LINES.PRODUCT_ID->PRODUCTS.PRODUCT_ID");
    }

    @Test
    void belowNinetyPercentIsNotARelation() {
        h2("CREATE TABLE P(K NUMBER)", "INSERT INTO P VALUES (1),(2),(3)",
                "CREATE TABLE C(K NUMBER)", "INSERT INTO C VALUES (1),(2),(7),(8)");
        assertThat(RelationInference.infer(engine, engine.listTables(), Set.of())).isEmpty();
    }

    @Test
    void numberAndTextColumnsAreNotCompared() {
        h2("CREATE TABLE P(K NUMBER)", "INSERT INTO P VALUES (1),(2),(3)",
                "CREATE TABLE C(K VARCHAR2(5))", "INSERT INTO C VALUES ('1'),('2'),('3')");
        assertThat(RelationInference.infer(engine, engine.listTables(), Set.of())).isEmpty();
    }

    @Test
    void skipIdsAreNotReturned() {
        h2(SHOP);
        List<Relation> rs = RelationInference.infer(engine, engine.listTables(),
                Set.of("ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID"));
        assertThat(ids(rs)).doesNotContain("ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID");
    }

    @Test
    void analysisDoesNotCommitPendingChanges() {
        h2(SHOP);
        engine.execute("INSERT INTO PRODUCTS VALUES (6,'p6')", 10);
        RelationInference.infer(engine, engine.listTables(), Set.of());
        engine.declaredRelations();
        engine.rollback();
        assertThat(engine.execute("SELECT COUNT(*) FROM PRODUCTS", 10).rows().get(0).get(0)).isEqualTo(5L);
    }

    @Test
    void readsDeclaredForeignKeys() {
        h2("CREATE TABLE DEPT(DEPTNO NUMBER PRIMARY KEY)",
                "CREATE TABLE EMP(EMPNO NUMBER PRIMARY KEY, DEPTNO NUMBER REFERENCES DEPT(DEPTNO))");
        List<Relation> rs = engine.declaredRelations();
        assertThat(rs).singleElement().satisfies(r -> {
            assertThat(r.id()).isEqualTo("EMP.DEPTNO->DEPT.DEPTNO");
            assertThat(r.kind()).isEqualTo(Relation.Kind.DECLARED);
            assertThat(r.matchRate()).isNull();
        });
    }

    @Test
    void duckDbLowercaseAndKoreanNames() {
        engine = new DuckDbEngine(tmp.resolve("r.duckdb"));
        engine.connect(null);
        engine.execute("CREATE TABLE 고객(고객번호 VARCHAR)", 10);
        engine.execute("INSERT INTO 고객 VALUES ('a'),('b'),('c')", 10);
        engine.execute("CREATE TABLE orders(고객번호 VARCHAR)", 10);
        engine.execute("INSERT INTO orders VALUES ('a'),('b'),('c'),('a')", 10);
        engine.commit();
        List<Relation> rs = RelationInference.infer(engine, engine.listTables(), Set.of());
        assertThat(ids(rs)).isEqualTo("orders.고객번호->고객.고객번호");
    }
}
