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

    /** body 컬럼의 DISTINCT·MIN·MAX를 거절하는 DB */
    private SqlEngine refusingBody() {
        return (SqlEngine) Proxy.newProxyInstance(SqlEngine.class.getClassLoader(), new Class<?>[]{SqlEngine.class}, (proxy, m, args) -> {
            if (m.getName().equals("execute") && args[0] instanceof String sql
                    && (sql.contains("DISTINCT \"BODY\"") || sql.contains("MIN(\"BODY\")"))) {
                throw new SqlEngineException("ORA-22849: type CLOB is not supported for this function");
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
        assertThat(body.error()).isEqualTo("ORA-22849: type CLOB is not supported for this function");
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
}
