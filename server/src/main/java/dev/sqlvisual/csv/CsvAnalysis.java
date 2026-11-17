package dev.sqlvisual.csv;

import java.nio.charset.Charset;
import java.util.List;

/** CSV 파일을 끝까지 읽어 정한 결과. sample은 처음 5행. */
public record CsvAnalysis(Charset charset, char delimiter, List<CsvColumn> columns,
                          List<List<String>> sample, long rowCount) {
}
