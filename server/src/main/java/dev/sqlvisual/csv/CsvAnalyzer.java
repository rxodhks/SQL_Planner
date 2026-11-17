package dev.sqlvisual.csv;

import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PushbackReader;
import java.io.Reader;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.Charset;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CoderResult;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.Set;

/** CSV 파일을 한 번 끝까지 읽어 인코딩, 구분자, 컬럼 이름과 타입, 행 수를 정한다. */
public final class CsvAnalyzer {

    static final Charset MS949 = Charset.forName("MS949");
    private static final int SNIFF_BYTES = 4 * 1024 * 1024;
    private static final int SAMPLE_ROWS = 5;
    private static final char[] DELIMITERS = {',', '\t', ';', '|'};

    private CsvAnalyzer() {
    }

    public static CsvAnalysis analyze(Path file) {
        Charset cs = detectCharset(file);
        char delimiter = detectDelimiter(file, cs);
        try (CsvReader reader = new CsvReader(open(file, cs), delimiter)) {
            List<String> header = reader.next();
            if (header == null) {
                throw new IllegalArgumentException("CSV 파일이 비어 있습니다");
            }
            int n = header.size();
            Stats[] stats = new Stats[n];
            Arrays.setAll(stats, i -> new Stats());
            List<List<String>> sample = new ArrayList<>();
            long rows = 0;
            List<String> record;
            while ((record = reader.next()) != null) {
                rows++;
                List<String> values = normalize(record, n, rows);
                for (int i = 0; i < n; i++) {
                    stats[i].add(values.get(i));
                }
                if (sample.size() < SAMPLE_ROWS) {
                    sample.add(values);
                }
            }
            Set<String> taken = new HashSet<>();
            List<CsvColumn> columns = new ArrayList<>(n);
            for (int i = 0; i < n; i++) {
                String source = header.get(i);
                columns.add(new CsvColumn(source, Identifiers.of(source, i, taken), stats[i].type(),
                        stats[i].maxLength, stats[i].scale));
            }
            return new CsvAnalysis(cs, delimiter, columns, sample, rows);
        }
    }

    /** 머리글을 뺀 데이터 행. 각 행은 컬럼 수에 맞춰지고 빈 값은 null. */
    public static CloseableIterator<List<String>> rows(Path file, Charset cs, char delimiter, int columnCount) {
        CsvReader reader = new CsvReader(open(file, cs), delimiter);
        reader.next(); // 머리글
        return new CloseableIterator<>() {
            private List<String> next = reader.next();
            private long index;

            @Override
            public boolean hasNext() {
                return next != null;
            }

            @Override
            public List<String> next() {
                if (next == null) {
                    throw new NoSuchElementException();
                }
                List<String> current = normalize(next, columnCount, ++index);
                next = reader.next();
                return current;
            }

            @Override
            public void close() {
                reader.close();
            }
        };
    }

    static List<String> normalize(List<String> record, int n, long rowNumber) {
        if (record.size() > n) {
            for (int i = n; i < record.size(); i++) {
                if (!record.get(i).isBlank()) {
                    throw new IllegalArgumentException(
                            "%d행의 값 개수(%d)가 머리글(%d)보다 많습니다".formatted(rowNumber, record.size(), n));
                }
            }
        }
        List<String> out = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            String v = i < record.size() ? record.get(i) : null;
            out.add(v == null || v.isBlank() ? null : v);
        }
        return out;
    }

    static Charset detectCharset(Path file) {
        byte[] head = readHead(file);
        if (head.length >= 3 && (head[0] & 0xFF) == 0xEF && (head[1] & 0xFF) == 0xBB && (head[2] & 0xFF) == 0xBF) {
            return StandardCharsets.UTF_8;
        }
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
        CharBuffer out = CharBuffer.allocate(head.length + 1);
        CoderResult result = decoder.decode(ByteBuffer.wrap(head), out, false);
        return result.isError() ? MS949 : StandardCharsets.UTF_8;
    }

    static char detectDelimiter(Path file, Charset cs) {
        try (Reader r = open(file, cs)) {
            StringBuilder line = new StringBuilder();
            int c;
            boolean quoted = false;
            while ((c = r.read()) != -1) {
                if (c == '"') {
                    quoted = !quoted;
                }
                if (!quoted && (c == '\n' || c == '\r')) {
                    break;
                }
                if (!quoted) {
                    line.append((char) c);
                }
            }
            char best = ',';
            long bestCount = 0;
            for (char d : DELIMITERS) {
                long count = line.chars().filter(ch -> ch == d).count();
                if (count > bestCount) {
                    best = d;
                    bestCount = count;
                }
            }
            return best;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static byte[] readHead(Path file) {
        try (InputStream in = Files.newInputStream(file)) {
            return in.readNBytes(SNIFF_BYTES);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static Reader open(Path file, Charset cs) {
        try {
            PushbackReader r = new PushbackReader(new InputStreamReader(Files.newInputStream(file), cs), 1);
            int first = r.read();
            if (first != -1 && first != '﻿') {
                r.unread(first);
            }
            return r;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** 한 컬럼의 값들을 보며 어떤 타입이 모두에 맞는지 기록한다. */
    private static final class Stats {
        boolean any;
        boolean allInteger = true;
        boolean allNumber = true;
        boolean allDate = true;
        boolean allDateTime = true;
        boolean leadingZero;
        int maxLength;
        int scale;

        void add(String raw) {
            if (raw == null) {
                return;
            }
            any = true;
            maxLength = Math.max(maxLength, raw.codePointCount(0, raw.length()));
            String v = raw.strip();
            boolean integer = ValueConverter.INTEGER.matcher(v).matches();
            if (integer && (v.startsWith("0") || v.startsWith("-0")) && v.replace("-", "").length() > 1) {
                leadingZero = true;
            }
            allInteger &= integer;
            boolean number = ValueConverter.isNumber(v);
            allNumber &= number;
            if (number) {
                scale = Math.max(scale, ValueConverter.scaleOf(v));
            }
            boolean date = ValueConverter.parseDate(v) != null;
            allDate &= date;
            allDateTime &= date || ValueConverter.parseDateTime(v) != null;
        }

        ColumnType type() {
            if (!any || leadingZero) {
                return ColumnType.TEXT;
            }
            if (allInteger) {
                return ColumnType.INTEGER;
            }
            if (allNumber) {
                return ColumnType.DECIMAL;
            }
            if (allDate) {
                return ColumnType.DATE;
            }
            if (allDateTime) {
                return ColumnType.TIMESTAMP;
            }
            return ColumnType.TEXT;
        }
    }
}
