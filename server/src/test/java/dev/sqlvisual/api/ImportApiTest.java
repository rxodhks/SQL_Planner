package dev.sqlvisual.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.sqlvisual.csv.ColumnType;
import dev.sqlvisual.csv.CsvColumn;
import dev.sqlvisual.engine.EngineKind;
import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.TableInfo;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest
@Import(ImportService.class)
@TestPropertySource(properties = "sqlplanner.data-dir=${java.io.tmpdir}/sql-planner-import-test-${random.uuid}")
class ImportApiTest {

    @Autowired
    MockMvc mvc;

    @Autowired
    ObjectMapper json;

    @MockitoBean
    EngineManager manager;

    @MockitoBean
    RelationService relationService;

    @MockitoBean
    SampleService sampleService;

    @MockitoBean
    GroupService groupService;

    @MockitoBean
    DmlPreviewService dmlPreviewService;

    @MockitoBean
    LimitService limitService;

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


    @MockitoBean

    SetOpService setOpService;


    @MockitoBean

    WindowService windowService;

    SqlEngine engine = mock(SqlEngine.class);

    @BeforeEach
    void setUp() {
        when(manager.current()).thenReturn(engine);
        when(engine.kind()).thenReturn(EngineKind.H2);
    }

    private String preview(String fileName, String content) throws Exception {
        String body = mvc.perform(multipart("/api/import/preview")
                        .file(new MockMultipartFile("file", fileName, "text/csv", content.getBytes(StandardCharsets.UTF_8))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return json.readTree(body).get("id").asText();
    }

    @Test
    void previewReturnsInferredColumns() throws Exception {
        mvc.perform(multipart("/api/import/preview")
                        .file(new MockMultipartFile("file", "orders.csv", "text/csv",
                                "id,date\n1,2026-11-01\n".getBytes(StandardCharsets.UTF_8))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").isNotEmpty())
                .andExpect(jsonPath("$.fileName").value("orders.csv"))
                .andExpect(jsonPath("$.tableName").value("ORDERS"))
                .andExpect(jsonPath("$.encoding").value("UTF-8"))
                .andExpect(jsonPath("$.delimiter").value(","))
                .andExpect(jsonPath("$.rowCount").value(1))
                .andExpect(jsonPath("$.columns[1].sourceName").value("date"))
                .andExpect(jsonPath("$.columns[1].name").value("DATE_"))
                .andExpect(jsonPath("$.columns[1].type").value("DATE"))
                .andExpect(jsonPath("$.sample[0][1]").value("2026-11-01"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void importUsesChosenNamesAndTypesAndDeletesUpload() throws Exception {
        when(engine.importRows(anyString(), anyList(), any())).thenReturn(2L);
        String id = preview("orders.csv", "id,day\n1,2026-11-01\n2,2026-11-02\n");
        mvc.perform(post("/api/import/" + id).contentType(MediaType.APPLICATION_JSON).content("""
                        {"tableName":"my_orders","columns":[{"name":"id","type":"TEXT"},{"name":"day","type":"DATE"}]}
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.tableName").value("MY_ORDERS"))
                .andExpect(jsonPath("$.rowCount").value(2));
        ArgumentCaptor<List<CsvColumn>> cols = ArgumentCaptor.forClass(List.class);
        verify(engine).importRows(eq("MY_ORDERS"), cols.capture(), any(Iterator.class));
        assertThat(cols.getValue().stream().map(CsvColumn::name)).containsExactly("ID", "DAY");
        assertThat(cols.getValue().stream().map(CsvColumn::type)).containsExactly(ColumnType.TEXT, ColumnType.DATE);

        mvc.perform(post("/api/import/" + id).contentType(MediaType.APPLICATION_JSON).content("""
                        {"tableName":"x","columns":[{"name":"a","type":"TEXT"},{"name":"b","type":"TEXT"}]}
                        """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("가져올 파일이 없습니다. 다시 선택하세요"));
    }

    @Test
    void rejectsBadColumnName() throws Exception {
        String id = preview("a.csv", "a\n1\n");
        mvc.perform(post("/api/import/" + id).contentType(MediaType.APPLICATION_JSON).content("""
                        {"tableName":"t","columns":[{"name":"bad name","type":"TEXT"}]}
                        """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("이름 'bad name'에는 글자, 숫자, _만 쓸 수 있고 글자로 시작해야 합니다"));
    }

    @Test
    void rejectsDuplicateColumnNames() throws Exception {
        String id = preview("a.csv", "a,b\n1,2\n");
        mvc.perform(post("/api/import/" + id).contentType(MediaType.APPLICATION_JSON).content("""
                        {"tableName":"t","columns":[{"name":"x","type":"TEXT"},{"name":"X","type":"TEXT"}]}
                        """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("컬럼 이름 'X'가 두 번 쓰였습니다"));
    }

    @Test
    void cancelDeletesUpload() throws Exception {
        String id = preview("a.csv", "a\n1\n");
        mvc.perform(delete("/api/import/" + id)).andExpect(status().isOk()).andExpect(jsonPath("$.ok").value(true));
        mvc.perform(post("/api/import/" + id).contentType(MediaType.APPLICATION_JSON).content("""
                        {"tableName":"t","columns":[{"name":"a","type":"TEXT"}]}
                        """))
                .andExpect(status().isBadRequest());
    }

    @Test
    void malformedCsvIs400() throws Exception {
        mvc.perform(multipart("/api/import/preview")
                        .file(new MockMultipartFile("file", "a.csv", "text/csv", "a\n1,2\n".getBytes(StandardCharsets.UTF_8))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("1행의 값 개수(2)가 머리글(1)보다 많습니다"));
    }

    @Test
    void tablesListsCurrentEngine() throws Exception {
        when(engine.listTables()).thenReturn(List.of(
                new TableInfo("ORDERS", List.of(new TableInfo.Column("ID", "NUMBER"), new TableInfo.Column("NAME", "VARCHAR2(40)")))));
        mvc.perform(get("/api/tables"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].name").value("ORDERS"))
                .andExpect(jsonPath("$[0].columns[1].name").value("NAME"))
                .andExpect(jsonPath("$[0].columns[1].type").value("VARCHAR2(40)"));
    }

    @SuppressWarnings("unused")
    private static JsonNode unused;
}
