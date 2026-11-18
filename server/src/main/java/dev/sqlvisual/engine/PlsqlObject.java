package dev.sqlvisual.engine;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** CREATE 문이 컴파일하는 PL/SQL 프로그램(프로시저, 함수, 패키지, 트리거, 타입). owner는 쓴 경우에만. */
public record PlsqlObject(String owner, String name, String type) {

    private static final String NAME = "(\"[^\"]+\"|[\\p{L}_][\\p{L}\\p{N}_$#]*)";
    private static final Pattern CREATE = Pattern.compile(
            "^CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:(?:NON)?EDITIONABLE\\s+)?"
                    + "(PACKAGE\\s+BODY|TYPE\\s+BODY|PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE)\\s+"
                    + NAME + "(?:\\s*\\.\\s*" + NAME + ")?",
            Pattern.CASE_INSENSITIVE);

    /** 프로그램을 만드는 문장이 아니면 null. */
    public static PlsqlObject parse(String sql) {
        if (sql == null) {
            return null;
        }
        Matcher m = CREATE.matcher(skipComments(sql));
        if (!m.find()) {
            return null;
        }
        String type = m.group(1).toUpperCase(Locale.ROOT).replaceAll("\\s+", " ");
        String first = name(m.group(2));
        String second = m.group(3) == null ? null : name(m.group(3));
        return second == null ? new PlsqlObject(null, first, type) : new PlsqlObject(first, second, type);
    }

    private static String name(String written) {
        return written.startsWith("\"") ? written.substring(1, written.length() - 1) : written.toUpperCase(Locale.ROOT);
    }

    /** 앞쪽 공백과 주석을 건너뛴다. */
    private static String skipComments(String sql) {
        int i = 0;
        while (i < sql.length()) {
            if (Character.isWhitespace(sql.charAt(i))) {
                i++;
            } else if (sql.startsWith("--", i)) {
                int nl = sql.indexOf('\n', i);
                i = nl < 0 ? sql.length() : nl + 1;
            } else if (sql.startsWith("/*", i)) {
                int end = sql.indexOf("*/", i + 2);
                i = end < 0 ? sql.length() : end + 2;
            } else {
                break;
            }
        }
        return sql.substring(i);
    }
}
