package dev.sqlvisual.engine;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** PL/SQL을 쓰는 사람을 위한 실행 보조: 출력(DBMS_OUTPUT)과 컴파일 오류. */
class PlsqlSupportTest {

    @Test
    void findsTheObjectThatACreateStatementCompiles() {
        assertThat(PlsqlObject.parse("CREATE OR REPLACE PROCEDURE add_one(x NUMBER) IS BEGIN NULL; END;"))
                .isEqualTo(new PlsqlObject(null, "ADD_ONE", "PROCEDURE"));
        assertThat(PlsqlObject.parse("create function f return number as begin return 1; end;"))
                .isEqualTo(new PlsqlObject(null, "F", "FUNCTION"));
        assertThat(PlsqlObject.parse("  -- 주석\n CREATE OR REPLACE EDITIONABLE PACKAGE BODY hr.pkg AS END;"))
                .isEqualTo(new PlsqlObject("HR", "PKG", "PACKAGE BODY"));
        assertThat(PlsqlObject.parse("CREATE OR REPLACE TRIGGER \"Mixed\" BEFORE INSERT ON t BEGIN NULL; END;"))
                .isEqualTo(new PlsqlObject(null, "Mixed", "TRIGGER"));
        assertThat(PlsqlObject.parse("CREATE TYPE point AS OBJECT (x NUMBER)"))
                .isEqualTo(new PlsqlObject(null, "POINT", "TYPE"));
        assertThat(PlsqlObject.parse("CREATE OR REPLACE TYPE BODY point AS END;"))
                .isEqualTo(new PlsqlObject(null, "POINT", "TYPE BODY"));
        assertThat(PlsqlObject.parse("CREATE TABLE p (x NUMBER)")).isNull();
        assertThat(PlsqlObject.parse("BEGIN NULL; END;")).isNull();
        assertThat(PlsqlObject.parse("SELECT 'CREATE PROCEDURE x' FROM dual")).isNull();
    }

    /** 출력과 컴파일 오류를 흉내 내는 엔진(오라클 없이 연결 부분을 확인한다). */
    static class Fake extends JdbcEngineTest.H2Engine {
        final List<String> pending = new ArrayList<>();
        final List<String> prepared = new ArrayList<>();
        List<CompileError> errors = List.of();

        @Override
        protected void prepare(Connection c) {
            prepared.add("enabled");
        }

        @Override
        protected List<String> readOutput(Connection c) {
            List<String> out = new ArrayList<>(pending);
            pending.clear();
            return out;
        }

        @Override
        protected List<CompileError> compileErrors(Connection c, PlsqlObject object) {
            return errors;
        }
    }

    private Fake engine;

    @BeforeEach
    void setUp() {
        engine = new Fake();
        engine.connect(new ConnectionInfo("localhost", 1521, "XE", "sa", ""));
    }

    @AfterEach
    void tearDown() {
        engine.disconnect();
    }

    @Test
    void preparesEachNewConnection() {
        assertThat(engine.prepared).containsExactly("enabled");
    }

    @Test
    void runningGivesBackWhatWasPrinted() {
        engine.pending.addAll(List.of("안녕", "2"));
        QueryResult r = engine.execute("SELECT 1 FROM dual", 10);
        assertThat(r.output()).containsExactly("안녕", "2");
        assertThat(engine.execute("SELECT 1 FROM dual", 10).output()).isEmpty();
    }

    @Test
    void outputPrintedBeforeAnErrorComesWithTheError() {
        engine.pending.add("여기까지 실행됨");
        assertThatThrownBy(() -> engine.execute("SELECT * FROM no_such_table", 10))
                .isInstanceOfSatisfying(SqlEngineException.class,
                        e -> assertThat(e.output()).containsExactly("여기까지 실행됨"));
        assertThat(engine.pending).isEmpty();
    }

    @Test
    void creatingAProgramReportsItsCompileErrors() {
        engine.errors = List.of(new CompileError(3, 5, "PLS-00201: identifier 'X' must be declared", "ERROR"));
        engine.execute("CREATE TABLE ok_table(x NUMBER)", 10);
        QueryResult plain = engine.execute("SELECT 1 FROM dual", 10);
        assertThat(plain.compileErrors()).isNull();
        // H2는 프로시저를 만들 수 없으므로 판정 경로만 확인한다: CREATE PROCEDURE면 오류 목록을 붙인다.
        assertThat(engine.compileErrorsFor("CREATE OR REPLACE PROCEDURE p IS BEGIN x; END;"))
                .containsExactly(new CompileError(3, 5, "PLS-00201: identifier 'X' must be declared", "ERROR"));
        assertThat(engine.compileErrorsFor("SELECT 1 FROM dual")).isNull();
    }

    @Test
    void enginesWithoutPlsqlHaveNoOutput() {
        JdbcEngineTest.H2Engine h2 = new JdbcEngineTest.H2Engine();
        h2.connect(new ConnectionInfo("localhost", 1521, "XE", "sa", ""));
        try {
            QueryResult r = h2.execute("SELECT 1 FROM dual", 10);
            assertThat(r.output()).isNull();
            assertThat(r.compileErrors()).isNull();
        } finally {
            h2.disconnect();
        }
    }
}
