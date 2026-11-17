package dev.sqlvisual.csv;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class CsvAnalyzerTest {

    @TempDir
    Path tmp;

    private Path write(String content, Charset cs) throws IOException {
        Path f = tmp.resolve("data.csv");
        Files.write(f, content.getBytes(cs));
        return f;
    }

    private static List<ColumnType> types(CsvAnalysis a) {
        return a.columns().stream().map(CsvColumn::type).toList();
    }

    @Test
    void infersTypesOverAllRows() throws IOException {
        Path f = write("""
                id,price,day,at,memo,zip
                1,"1,200",2026-11-01,2026-11-01 09:30:00,hello,01234
                2,3.5,2026/11/02,2026-11-02T10:00,"a, b",12345
                3,,2026.11.03,,,99999
                """, StandardCharsets.UTF_8);
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        assertThat(types(a)).containsExactly(ColumnType.INTEGER, ColumnType.DECIMAL, ColumnType.DATE,
                ColumnType.TIMESTAMP, ColumnType.TEXT, ColumnType.TEXT);
        assertThat(a.rowCount()).isEqualTo(3);
        assertThat(a.columns().get(1).scale()).isEqualTo(1);
        assertThat(a.columns().get(4).maxLength()).isEqualTo(5);
        assertThat(a.sample().get(1)).containsExactly("2", "3.5", "2026/11/02", "2026-11-02T10:00", "a, b", "12345");
        assertThat(a.sample().get(2).get(1)).isNull();
    }

    @Test
    void readsUtf8WithBom() throws IOException {
        byte[] body = "이름,나이\n김하늘,30\n".getBytes(StandardCharsets.UTF_8);
        byte[] withBom = new byte[body.length + 3];
        withBom[0] = (byte) 0xEF;
        withBom[1] = (byte) 0xBB;
        withBom[2] = (byte) 0xBF;
        System.arraycopy(body, 0, withBom, 3, body.length);
        Path f = tmp.resolve("bom.csv");
        Files.write(f, withBom);
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        assertThat(a.charset()).isEqualTo(StandardCharsets.UTF_8);
        assertThat(a.columns().get(0).sourceName()).isEqualTo("이름");
        assertThat(a.columns().get(0).name()).isEqualTo("이름");
    }

    @Test
    void readsExcelKoreanCsvAsMs949() throws IOException {
        Path f = write("고객명,도시\n김하늘,서울\n", Charset.forName("MS949"));
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        assertThat(a.charset().name()).isEqualTo("x-windows-949");
        assertThat(a.sample().get(0)).containsExactly("김하늘", "서울");
    }

    @Test
    void detectsTabDelimiter() throws IOException {
        Path f = write("a\tb\n1\t2\n", StandardCharsets.UTF_8);
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        assertThat(a.delimiter()).isEqualTo('\t');
        assertThat(a.columns()).hasSize(2);
    }

    @Test
    void quotedFieldsMayContainNewlinesAndQuotes() throws IOException {
        Path f = write("a,b\n\"line1\nline2\",\"say \"\"hi\"\"\"\n", StandardCharsets.UTF_8);
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        assertThat(a.rowCount()).isEqualTo(1);
        assertThat(a.sample().get(0)).containsExactly("line1\nline2", "say \"hi\"");
    }

    @Test
    void shortRowsArePaddedWithNull() throws IOException {
        Path f = write("a,b,c\n1,2\n", StandardCharsets.UTF_8);
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        assertThat(a.sample().get(0)).isEqualTo(Arrays.asList("1", "2", null));
    }

    @Test
    void emptyColumnIsText() throws IOException {
        Path f = write("a,b\n1,\n2,\n", StandardCharsets.UTF_8);
        assertThat(types(CsvAnalyzer.analyze(f)).get(1)).isEqualTo(ColumnType.TEXT);
    }

    @Test
    void rowsIteratesAllDataRows() throws IOException {
        Path f = write("a,b\n1,x\n2,\n", StandardCharsets.UTF_8);
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        List<List<String>> all = new ArrayList<>();
        try (var it = CsvAnalyzer.rows(f, a.charset(), a.delimiter(), a.columns().size())) {
            it.forEachRemaining(all::add);
        }
        assertThat(all).containsExactly(List.of("1", "x"), Arrays.asList("2", null));
    }

    @Test
    void headerNamesBecomeSafeIdentifiers() throws IOException {
        Path f = write("order,Date,unit price,,1st,unit price\n1,2,3,4,5,6\n", StandardCharsets.UTF_8);
        CsvAnalysis a = CsvAnalyzer.analyze(f);
        assertThat(a.columns().stream().map(CsvColumn::name))
                .containsExactly("ORDER_", "DATE_", "UNIT_PRICE", "COL_4", "C_1ST", "UNIT_PRICE_2");
    }
}
