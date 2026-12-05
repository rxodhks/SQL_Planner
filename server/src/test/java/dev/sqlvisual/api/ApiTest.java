package dev.sqlvisual.api;

import dev.sqlvisual.engine.ConnectRequest;
import dev.sqlvisual.engine.EngineKind;
import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest
class ApiTest {

    private static final String ORACLE_BODY = """
            {"engine":"ORACLE","host":"localhost","port":1521,"serviceName":"XE","username":"scott","password":"tiger"}
            """;

    @Autowired
    MockMvc mvc;

    @MockitoBean
    EngineManager manager;

    @MockitoBean
    RelationService relationService;

    @MockitoBean
    ImportService importService;

    @MockitoBean
    SampleService sampleService;

    @MockitoBean
    GroupService groupService;

    @MockitoBean
    DmlPreviewService dmlPreviewService;

    @MockitoBean
    LimitService limitService;


    @MockitoBean

    SetOpService setOpService;


    @MockitoBean

    WindowService windowService;

    /** 0행 진단(이 테스트의 관심사가 아니다: 컨트롤러가 뜨도록만) */
    @MockitoBean
    DiagnoseService diagnoseService;

    /** 실행 계획(이 테스트의 관심사가 아니다: 컨트롤러가 뜨도록만) */
    @MockitoBean
    ExplainService explainService;

    @MockitoBean
    TraceService traceService;

    @MockitoBean
    ProfileService profileService;

    @MockitoBean
    CompareService compareService;

    SqlEngine engine = mock(SqlEngine.class);

    @BeforeEach
    void setUp() {
        when(manager.current()).thenReturn(engine);
        when(engine.kind()).thenReturn(EngineKind.H2);
        when(engine.isConnected()).thenReturn(true);
        when(manager.label()).thenReturn("/home/me/.sql-planner/h2");
    }

    private void becomeOracle() {
        when(engine.kind()).thenReturn(EngineKind.ORACLE);
        when(manager.label()).thenReturn("scott@localhost:1521/XE");
    }

    @Test
    void sessionReportsBuiltinH2OnStart() throws Exception {
        mvc.perform(get("/api/session"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(true))
                .andExpect(jsonPath("$.engine").value("H2"))
                .andExpect(jsonPath("$.engineLabel").value("내장 H2 · 오라클식"))
                .andExpect(jsonPath("$.label").value("/home/me/.sql-planner/h2"))
                .andExpect(jsonPath("$.canvasCommittedOnly").value(false));
        // 실행이 오류로 끝나도 화면이 물어볼 수 있게 세션 상태에도 담는다
        when(engine.samplesSeeCommittedOnly()).thenReturn(true);
        mvc.perform(get("/api/session")).andExpect(jsonPath("$.canvasCommittedOnly").value(true));
    }

    @Test
    void connectOracleReturnsLabelWithoutPassword() throws Exception {
        becomeOracle();
        mvc.perform(post("/api/session/connect").contentType(MediaType.APPLICATION_JSON).content(ORACLE_BODY))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(true))
                .andExpect(jsonPath("$.engine").value("ORACLE"))
                .andExpect(jsonPath("$.engineLabel").value("오라클"))
                .andExpect(jsonPath("$.label").value("scott@localhost:1521/XE"))
                .andExpect(jsonPath("$.password").doesNotExist());
        verify(manager).connect(new ConnectRequest(EngineKind.ORACLE, "localhost", 1521, "XE", "scott", "tiger"));
    }

    @Test
    void connectDuckDbNeedsNoCredentials() throws Exception {
        mvc.perform(post("/api/session/connect").contentType(MediaType.APPLICATION_JSON).content("{\"engine\":\"DUCKDB\"}"))
                .andExpect(status().isOk());
        verify(manager).connect(new ConnectRequest(EngineKind.DUCKDB, null, null, null, null, null));
    }

    @Test
    void connectWithoutEngine400() throws Exception {
        mvc.perform(post("/api/session/connect").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("엔진을 선택하세요"));
        verify(manager, never()).connect(any());
    }

    @Test
    void connectFailureReturns400WithDatabaseMessage() throws Exception {
        doThrow(new SqlEngineException("ORA-01017: invalid username/password; logon denied"))
                .when(manager).connect(any());
        mvc.perform(post("/api/session/connect").contentType(MediaType.APPLICATION_JSON).content(ORACLE_BODY))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("ORA-01017: invalid username/password; logon denied"));
    }

    @Test
    void sessionWhenNotConnected() throws Exception {
        when(engine.isConnected()).thenReturn(false);
        mvc.perform(get("/api/session"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(false))
                .andExpect(jsonPath("$.label").doesNotExist());
    }

    @Test
    void disconnect() throws Exception {
        mvc.perform(post("/api/session/disconnect"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(false));
        verify(manager).disconnect();
    }

    @Test
    void commitAndRollback() throws Exception {
        mvc.perform(post("/api/session/commit")).andExpect(status().isOk()).andExpect(jsonPath("$.ok").value(true));
        mvc.perform(post("/api/session/rollback")).andExpect(status().isOk()).andExpect(jsonPath("$.ok").value(true));
        verify(engine).commit();
        verify(engine).rollback();
    }

    @Test
    void bindValuesArePassedToTheEngineAndOutValuesComeBack() throws Exception {
        java.util.List<dev.sqlvisual.engine.BindParam> params = java.util.List.of(
                new dev.sqlvisual.engine.BindParam("NUMBER", 3, false), new dev.sqlvisual.engine.BindParam("NUMBER", null, true));
        when(engine.execute(eq("DECLARE sqlp_b1 NUMBER := ?; BEGIN sqlp_b1 := sqlp_b1 + 1; ? := sqlp_b1; END;"), eq(1000), eq(params)))
                .thenReturn(new QueryResult(List.of(), List.of(), false, 0, 1, List.of(), null, java.util.Arrays.asList((Object) 4)));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sql\":\"DECLARE sqlp_b1 NUMBER := ?; BEGIN sqlp_b1 := sqlp_b1 + 1; ? := sqlp_b1; END;\","
                                + "\"params\":[{\"type\":\"NUMBER\",\"value\":3,\"out\":false},{\"type\":\"NUMBER\",\"value\":null,\"out\":true}]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.binds[0]").value(4))
                .andExpect(jsonPath("$.pageId").value(org.hamcrest.Matchers.nullValue()));
    }

    @Test
    void queryReturnsResultWithMax1000Rows() throws Exception {
        when(engine.execute(eq("SELECT 1 FROM dual"), eq(1000)))
                .thenReturn(new QueryResult(List.of("1"), List.of(List.of(1L)), false, null, 4));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT 1 FROM dual\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.columns[0]").value("1"))
                .andExpect(jsonPath("$.rows[0][0]").value(1))
                .andExpect(jsonPath("$.updateCount").isEmpty())
                .andExpect(jsonPath("$.canvasCommittedOnly").value(false));
    }

    @Test
    void queryTellsWhetherTheCanvasSeesOnlyCommittedData() throws Exception {
        when(engine.execute(eq("DELETE FROM t"), eq(1000))).thenReturn(new QueryResult(List.of(), List.of(), false, 3, 4));
        when(engine.samplesSeeCommittedOnly()).thenReturn(true);
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"DELETE FROM t\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.canvasCommittedOnly").value(true));
    }

    @Test
    void longReadOnlyQueryGetsAPageIdAndPagesComeFromTheEngine() throws Exception {
        when(engine.isConnected()).thenReturn(true);
        List<List<Object>> rows = java.util.Collections.nCopies(1000, List.of((Object) 1L));
        when(engine.execute(eq("SELECT id FROM big;"), eq(1000)))
                .thenReturn(new QueryResult(List.of("ID"), rows, true, null, 4));
        String body = mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT id FROM big;\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.truncated").value(true))
                .andExpect(jsonPath("$.pageId").isString())
                .andReturn().getResponse().getContentAsString();
        String id = body.replaceAll("(?s).*\"pageId\":\"([^\"]+)\".*", "$1");

        when(engine.readPage(eq("SELECT id FROM big"), eq(2), eq(1000)))
                .thenReturn(new dev.sqlvisual.engine.PageRead(List.of("ID"), List.of(List.of(2001L)), false));
        mvc.perform(post("/api/query/page").contentType(MediaType.APPLICATION_JSON).content("{\"id\":\"" + id + "\",\"page\":2}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.page").value(2))
                .andExpect(jsonPath("$.rows[0][0]").value(2001))
                .andExpect(jsonPath("$.hasMore").value(false));

        when(engine.executeOwn(eq("SELECT COUNT(*) FROM (\nSELECT id FROM big\n) \"SQLP_COUNT\""), eq(1), eq(60)))
                .thenReturn(new QueryResult(List.of("C"), List.of(List.of(2001L)), false, null, 1));
        mvc.perform(post("/api/query/count").contentType(MediaType.APPLICATION_JSON).content("{\"id\":\"" + id + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2001));
    }

    @Test
    void shortOrWritingResultsHaveNoPagesAndOldPageIdsExpire() throws Exception {
        when(engine.execute(eq("SELECT 1 FROM dual"), eq(1000)))
                .thenReturn(new QueryResult(List.of("1"), List.of(List.of(1L)), false, null, 4));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT 1 FROM dual\"}"))
                .andExpect(jsonPath("$.pageId").isEmpty());
        // 다시 실행하면 부작용이 생길 수 있는 문장은 페이지를 나누지 않는다
        when(engine.execute(eq("INSERT INTO t SELECT * FROM s RETURNING *"), eq(1000)))
                .thenReturn(new QueryResult(List.of("A"), java.util.Collections.nCopies(1000, List.of((Object) 1L)), true, null, 4));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"INSERT INTO t SELECT * FROM s RETURNING *\"}"))
                .andExpect(jsonPath("$.truncated").value(true))
                .andExpect(jsonPath("$.pageId").isEmpty());
        mvc.perform(post("/api/query/page").contentType(MediaType.APPLICATION_JSON).content("{\"id\":\"old\",\"page\":1}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("결과가 바뀌었습니다. 쿼리를 다시 실행하세요"));
    }

    @Test
    void rehearsalRunsThroughTheEngineAndRefusesWhatCannotBeUndone() throws Exception {
        when(engine.rehearse(eq("DELETE FROM t WHERE id = 1"), eq(List.of("T")), eq(50_000)))
                .thenReturn(new dev.sqlvisual.engine.Rehearsal(1, null, List.of()));
        mvc.perform(post("/api/preview/rehearse").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"sql\":\"DELETE FROM t WHERE id = 1;\",\"tables\":[\"T\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.updateCount").value(1));
        for (String sql : List.of("CREATE TABLE x (a NUMBER)", "TRUNCATE TABLE t", "BEGIN DELETE FROM t; COMMIT; END;",
                "BEGIN EXECUTE IMMEDIATE 'DROP TABLE t'; END;", "SELECT 1 FROM dual")) {
            mvc.perform(post("/api/preview/rehearse").contentType(MediaType.APPLICATION_JSON)
                            .content("{\"sql\":\"" + sql.replace("'", "\\u0027") + "\",\"tables\":[]}"))
                    .andExpect(status().isBadRequest());
        }
        verify(engine, org.mockito.Mockito.times(1)).rehearse(any(), any(), anyInt());
    }

    @Test
    void queryErrorKeepsDatabaseMessage() throws Exception {
        when(engine.execute(any(), anyInt())).thenThrow(new SqlEngineException("ORA-00942: table or view does not exist"));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT * FROM x\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("ORA-00942: table or view does not exist"));
    }

    @Test
    void queryWithoutSqlField() throws Exception {
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("실행할 SQL이 없습니다"));
    }

    @Test
    void unexpectedErrorReturns500WithGenericMessage() throws Exception {
        when(engine.execute(any(), anyInt())).thenThrow(new IllegalStateException("boom"));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT 1 FROM dual\"}"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.error").value("서버 오류가 발생했습니다"));
    }
}
