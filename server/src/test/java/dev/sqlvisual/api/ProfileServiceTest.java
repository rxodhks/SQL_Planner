package dev.sqlvisual.api;

import dev.sqlvisual.engine.H2Engine;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;

/** DB가 한 컬럼의 집계를 거절해도(오라클 CLOB의 DISTINCT 같은) 나머지 컬럼은 정확히 세고, 거절 이유를 그대로 담는다 */
class ProfileServiceTest {

    @TempDir
    Path dir;

    private H2Engine h2;

    @BeforeEach
    void setUp() {
        h2 = new H2Engine(dir);
        h2.connect(null);
        h2.execute("CREATE TABLE p(id NUMBER, body VARCHAR2(10))", 10);
        h2.execute("INSERT INTO p VALUES (1,'a'),(2,'a'),(3,NULL)", 10);
        h2.commit();
    }

    @AfterEach
    void tearDown() {
        h2.disconnect();
    }

    /** body 컬럼의 COUNT·DISTINCT·MIN·MAX를 모두 거절하는 DB(오라클 23ai가 CLOB에 그렇다: ORA-22849) */
    private SqlEngine refusingBody() {
        return (SqlEngine) Proxy.newProxyInstance(SqlEngine.class.getClassLoader(), new Class<?>[]{SqlEngine.class}, (proxy, m, args) -> {
            if (m.getName().equals("execute") && args[0] instanceof String sql
                    && (sql.contains("DISTINCT \"BODY\"") || sql.contains("MIN(\"BODY\")") || sql.contains("COUNT(\"BODY\")"))) {
                throw new SqlEngineException("ORA-22849: Type CLOB is not supported for this function or operator");
            }
            try {
                return m.invoke(h2, args);
            } catch (InvocationTargetException e) {
                throw e.getCause();
            }
        });
    }

    @Test
    void aRefusedColumnKeepsItsNullCountAndSaysWhy() {
        ProfileService.Profile p = new ProfileService(null).profile(refusingBody(), new ProfileService.Request("P"));
        assertThat(p.rows()).isEqualTo(3);
        ProfileService.Column id = p.columns().get(0);
        assertThat(id.distinct()).isEqualTo(3);
        assertThat(id.key()).isTrue();
        assertThat(id.error()).isNull();
        ProfileService.Column body = p.columns().get(1);
        assertThat(body.nulls()).isEqualTo(1);
        assertThat(body.distinct()).isNull();
        assertThat(body.min()).isNull();
        assertThat(body.key()).isFalse();
        assertThat(body.error()).isEqualTo("ORA-22849: Type CLOB is not supported for this function or operator");
    }

    @Test
    void numericTypesOfEveryEngineGetAnAverage() {
        for (String t : new String[]{"NUMBER", "NUMBER(10,2)", "DECFLOAT", "INTEGER", "BIGINT", "DOUBLE PRECISION", "DECIMAL(18,3)", "HUGEINT", "BINARY_DOUBLE", "FLOAT"}) {
            assertThat(ProfileService.numeric(t)).as(t).isTrue();
        }
        for (String t : new String[]{"VARCHAR2(10)", "CHARACTER VARYING(10)", "DATE", "TIMESTAMP", "CLOB", "INTERVAL DAY", "BOOLEAN", "JSON", "INTEGER ARRAY"}) {
            assertThat(ProfileService.numeric(t)).as(t).isFalse();
        }
    }

    @Test
    void onlyVariableLengthTextGetsTheSpaceAndCaseChecks() {
        for (String t : new String[]{"VARCHAR2(10)", "NVARCHAR2(5)", "CHARACTER VARYING(10)", "VARCHAR", "TEXT", "VARCHAR_IGNORECASE(3)"}) {
            assertThat(ProfileService.text(t)).as(t).isTrue();
        }
        for (String t : new String[]{"CHAR(5)", "CHARACTER(5)", "NCHAR(2)", "CLOB", "CHARACTER LARGE OBJECT(100)", "NUMBER", "DATE", "VARCHAR ARRAY"}) {
            assertThat(ProfileService.text(t)).as(t).isFalse();
        }
    }

    @Test
    void textChecksAreExactCountsFromTheDb() {
        h2.execute("CREATE TABLE t(name VARCHAR2(10), code CHAR(5))", 10);
        h2.execute("INSERT INTO t VALUES ('Seoul','A'),('SEOUL','A'),(' Busan','A'),('Busan ','A'),('busan','A'),('   ','A'),(NULL,'A')", 10);
        ProfileService svc = new ProfileService(null);
        ProfileService.TextChecks text = svc.values(h2, new ProfileService.ValuesRequest("T", "NAME")).text();
        // 공백만 있는 값('   ')도 앞뒤 공백이 있는 값이다
        assertThat(text.padded()).isEqualTo(3);
        assertThat(text.caseGroups()).isEqualTo(1);
        assertThat(text.caseExample()).containsExactly("SEOUL", "Seoul");
        assertThat(svc.values(h2, new ProfileService.ValuesRequest("T", "CODE")).text()).isNull();
        assertThat(svc.values(h2, new ProfileService.ValuesRequest("P", "BODY")).text()).isNotNull();
    }

    @Test
    void noCaseOnlyDifferencesMeansNoExample() {
        ProfileService.TextChecks text = new ProfileService(null).values(h2, new ProfileService.ValuesRequest("P", "BODY")).text();
        assertThat(text.padded()).isEqualTo(0);
        assertThat(text.caseGroups()).isEqualTo(0);
        assertThat(text.caseExample()).isNull();
    }
}
