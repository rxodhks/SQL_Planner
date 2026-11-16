package dev.sqlvisual.api;

import dev.sqlvisual.engine.ConnectionInfo;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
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
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest
class ApiTest {

    private static final String CONNECT_BODY = """
            {"host":"localhost","port":1521,"serviceName":"XE","username":"scott","password":"tiger"}
            """;

    @Autowired
    MockMvc mvc;

    @MockitoBean
    SqlEngine engine;

    private void connect() throws Exception {
        mvc.perform(post("/api/session/connect").contentType(MediaType.APPLICATION_JSON).content(CONNECT_BODY));
        when(engine.isConnected()).thenReturn(true);
    }

    @Test
    void connectReturnsLabelWithoutPassword() throws Exception {
        mvc.perform(post("/api/session/connect").contentType(MediaType.APPLICATION_JSON).content(CONNECT_BODY))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(true))
                .andExpect(jsonPath("$.engine").value("ORACLE"))
                .andExpect(jsonPath("$.label").value("scott@localhost:1521/XE"))
                .andExpect(jsonPath("$.password").doesNotExist());
        verify(engine).connect(new ConnectionInfo("localhost", 1521, "XE", "scott", "tiger"));
    }

    @Test
    void connectFailureReturns400WithDatabaseMessage() throws Exception {
        doThrow(new SqlEngineException("ORA-01017: invalid username/password; logon denied"))
                .when(engine).connect(any());
        mvc.perform(post("/api/session/connect").contentType(MediaType.APPLICATION_JSON).content(CONNECT_BODY))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("ORA-01017: invalid username/password; logon denied"));
    }

    @Test
    void sessionWhenNotConnected() throws Exception {
        mvc.perform(get("/api/session"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(false))
                .andExpect(jsonPath("$.label").doesNotExist());
    }

    @Test
    void sessionWhenConnectedHasLabelAndNoPassword() throws Exception {
        connect();
        mvc.perform(get("/api/session"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(true))
                .andExpect(jsonPath("$.engine").value("ORACLE"))
                .andExpect(jsonPath("$.label").value("scott@localhost:1521/XE"))
                .andExpect(jsonPath("$.password").doesNotExist());
    }

    @Test
    void disconnectClearsSession() throws Exception {
        connect();
        mvc.perform(post("/api/session/disconnect"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(false));
        verify(engine).disconnect();
        when(engine.isConnected()).thenReturn(false);
        mvc.perform(get("/api/session")).andExpect(jsonPath("$.connected").value(false));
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
                .andExpect(jsonPath("$.truncated").value(false))
                .andExpect(jsonPath("$.updateCount").isEmpty())
                .andExpect(jsonPath("$.elapsedMs").value(4));
    }

    @Test
    void queryErrorKeepsOracleMessage() throws Exception {
        when(engine.execute(any(), anyInt()))
                .thenThrow(new SqlEngineException("ORA-00942: table or view does not exist"));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT * FROM x\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("ORA-00942: table or view does not exist"));
    }

    @Test
    void queryWithoutConnectionReturnsGuidance() throws Exception {
        when(engine.execute(any(), anyInt())).thenThrow(new SqlEngineException("먼저 데이터베이스에 연결하세요"));
        mvc.perform(post("/api/query").contentType(MediaType.APPLICATION_JSON).content("{\"sql\":\"SELECT 1 FROM dual\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("먼저 데이터베이스에 연결하세요"));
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
