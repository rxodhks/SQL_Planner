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
                .andExpect(jsonPath("$.label").value("/home/me/.sql-planner/h2"));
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
    void queryReturnsResultWithMax1000Rows() throws Exception {
        when(engine.execute(eq("SELECT 1 FROM dual"), eq(1000)))
                .thenReturn(new QueryResult(List.of("1"), List.of(List.of(1L)), false, null, 4));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT 1 FROM dual\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.columns[0]").value("1"))
                .andExpect(jsonPath("$.rows[0][0]").value(1))
                .andExpect(jsonPath("$.updateCount").isEmpty());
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
