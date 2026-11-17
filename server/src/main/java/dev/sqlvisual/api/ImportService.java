package dev.sqlvisual.api;

import dev.sqlvisual.csv.CloseableIterator;
import dev.sqlvisual.csv.ColumnType;
import dev.sqlvisual.csv.CsvAnalysis;
import dev.sqlvisual.csv.CsvAnalyzer;
import dev.sqlvisual.csv.CsvColumn;
import dev.sqlvisual.csv.Identifiers;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/** 올린 CSV를 임시 파일로 두고, 미리보기와 가져오기를 맡는다. */
@Service
public class ImportService {

    public record Preview(String id, String fileName, String tableName, String encoding, String delimiter,
                          long rowCount, List<CsvColumn> columns, List<List<String>> sample) {
    }

    public record ColumnChoice(String name, ColumnType type) {
    }

    public record ImportRequest(String tableName, List<ColumnChoice> columns) {
    }

    public record ImportResult(String tableName, long rowCount) {
    }

    private record Pending(Path file, CsvAnalysis analysis) {
    }

    private static final Pattern NAME = Pattern.compile("[\\p{L}][\\p{L}\\p{N}_]*");
    private static final String GONE = "가져올 파일이 없습니다. 다시 선택하세요";

    private final Path uploads;
    private final Map<String, Pending> pending = new ConcurrentHashMap<>();

    public ImportService(@Value("${sqlplanner.data-dir:${user.home}/.sql-planner}") String dataDir) {
        this.uploads = Path.of(dataDir).resolve("uploads").toAbsolutePath();
        try {
            Files.createDirectories(uploads);
            try (Stream<Path> old = Files.list(uploads)) {
                old.forEach(ImportService::deleteQuietly);
            }
        } catch (IOException e) {
            throw new UncheckedIOException("업로드 폴더를 만들 수 없습니다: " + uploads, e);
        }
    }

    public Preview preview(MultipartFile upload) {
        String id = UUID.randomUUID().toString();
        Path file = uploads.resolve(id + ".csv");
        try (InputStream in = upload.getInputStream()) {
            Files.copy(in, file, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            throw new SqlEngineException("파일을 받지 못했습니다: " + e.getMessage(), e);
        }
        try {
            CsvAnalysis a = CsvAnalyzer.analyze(file);
            pending.put(id, new Pending(file, a));
            String fileName = upload.getOriginalFilename() == null ? "data.csv" : upload.getOriginalFilename();
            String encoding = a.charset().equals(StandardCharsets.UTF_8) ? "UTF-8" : "MS949";
            return new Preview(id, fileName, Identifiers.tableName(fileName), encoding, String.valueOf(a.delimiter()),
                    a.rowCount(), a.columns(), a.sample());
        } catch (IllegalArgumentException | UncheckedIOException e) {
            deleteQuietly(file);
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    public ImportResult importInto(String id, ImportRequest request, SqlEngine engine) {
        Pending p = pending.get(id);
        if (p == null) {
            throw new SqlEngineException(GONE);
        }
        List<CsvColumn> analyzed = p.analysis().columns();
        if (request == null || request.columns() == null || request.columns().size() != analyzed.size()) {
            throw new SqlEngineException("컬럼 수가 CSV와 다릅니다");
        }
        String table = checkName(request.tableName());
        Set<String> seen = new HashSet<>();
        List<CsvColumn> columns = new ArrayList<>(analyzed.size());
        for (int i = 0; i < analyzed.size(); i++) {
            ColumnChoice choice = request.columns().get(i);
            String name = checkName(choice.name());
            if (!seen.add(name)) {
                throw new SqlEngineException("컬럼 이름 '%s'가 두 번 쓰였습니다".formatted(name));
            }
            CsvColumn source = analyzed.get(i);
            ColumnType type = choice.type() == null ? source.type() : choice.type();
            int scale = type == ColumnType.DECIMAL && source.type() != ColumnType.DECIMAL ? 6 : source.scale();
            columns.add(new CsvColumn(source.sourceName(), name, type, source.maxLength(), scale));
        }
        try (CloseableIterator<List<String>> rows =
                     CsvAnalyzer.rows(p.file(), p.analysis().charset(), p.analysis().delimiter(), columns.size())) {
            long count = engine.importRows(table, columns, rows);
            forget(id);
            return new ImportResult(table, count);
        } catch (IllegalArgumentException | UncheckedIOException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    public void cancel(String id) {
        forget(id);
    }

    private void forget(String id) {
        Pending p = pending.remove(id);
        if (p != null) {
            deleteQuietly(p.file());
        }
    }

    private static String checkName(String raw) {
        String name = raw == null ? "" : raw.strip();
        if (!NAME.matcher(name).matches()) {
            throw new SqlEngineException("이름 '%s'에는 글자, 숫자, _만 쓸 수 있고 글자로 시작해야 합니다".formatted(name));
        }
        return name.toUpperCase(Locale.ROOT);
    }

    private static void deleteQuietly(Path file) {
        try {
            Files.deleteIfExists(file);
        } catch (IOException ignored) {
            // 다음 시작 때 지운다.
        }
    }
}
