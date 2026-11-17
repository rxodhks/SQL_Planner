package dev.sqlvisual.csv;

import java.util.Locale;
import java.util.Set;

/** CSV 머리글과 파일 이름을 따옴표 없이 쓸 수 있는 SQL 이름으로 바꾼다. */
public final class Identifiers {

    static final int MAX_LENGTH = 30;

    private static final Set<String> RESERVED = Set.of(
            "ACCESS", "ADD", "ALL", "ALTER", "ANALYSE", "ANALYZE", "AND", "ANTI", "ANY", "ARRAY", "AS", "ASC", "ASOF", "AT", "AUDIT", "BOTH", "COLLATE", "COLUMNS", "DEFERRABLE", "DESCRIBE", "DO", "GLOB", "ILIKE", "LATERAL", "LEADING", "LOCALTIME", "LOCALTIMESTAMP", "ONLY", "PIVOT", "PLACING", "POSITIONAL", "RETURNING", "SEMI", "SHOW", "SIMILAR", "SOME", "SUMMARIZE", "SYMMETRIC", "TRAILING", "UNPIVOT", "VARIADIC", "WINDOW", "BETWEEN", "BY", "CASE",
            "CAST", "CHAR", "CHECK", "CLUSTER", "COLUMN", "COMMENT", "COMPRESS", "CONNECT", "CONSTRAINT", "CREATE",
            "CROSS", "CURRENT", "CURRENT_DATE", "CURRENT_TIME", "CURRENT_TIMESTAMP", "CURRENT_USER", "DATE", "DAY",
            "DECIMAL", "DEFAULT", "DELETE", "DESC", "DISTINCT", "DROP", "ELSE", "END", "EXCEPT", "EXCLUSIVE", "EXISTS",
            "FALSE", "FETCH", "FILE", "FLOAT", "FOR", "FOREIGN", "FROM", "FULL", "GRANT", "GROUP", "HAVING", "HOUR",
            "IDENTIFIED", "IF", "IMMEDIATE", "IN", "INCREMENT", "INDEX", "INITIAL", "INNER", "INSERT", "INTEGER",
            "INTERSECT", "INTERVAL", "INTO", "IS", "JOIN", "KEY", "LEFT", "LEVEL", "LIKE", "LIMIT", "LOCK", "LONG",
            "MAXEXTENTS", "MINUS", "MINUTE", "MLSLABEL", "MODE", "MODIFY", "MONTH", "NATURAL", "NOAUDIT",
            "NOCOMPRESS", "NOT", "NOWAIT", "NULL", "NUMBER", "OF", "OFFLINE", "OFFSET", "ON", "ONLINE", "OPTION", "OR",
            "ORDER", "OUTER", "PCTFREE", "PRIMARY", "PRIOR", "PUBLIC", "QUALIFY", "RAW", "REFERENCES", "RENAME",
            "RESOURCE", "REVOKE", "RIGHT", "ROW", "ROWID", "ROWNUM", "ROWS", "SECOND", "SELECT", "SESSION", "SET",
            "SHARE", "SIZE", "SMALLINT", "START", "SUCCESSFUL", "SYNONYM", "SYSDATE", "TABLE", "THEN", "TIME",
            "TIMESTAMP", "TO", "TOP", "TRIGGER", "TRUE", "UID", "UNION", "UNIQUE", "UPDATE", "USER", "USING",
            "VALIDATE", "VALUE", "VALUES", "VARCHAR", "VARCHAR2", "VIEW", "WHEN", "WHENEVER", "WHERE", "WITH", "YEAR");

    private Identifiers() {
    }

    /** CSV 머리글 하나를 컬럼 이름으로. index는 0부터, taken에 결과를 추가한다. */
    public static String of(String raw, int index, Set<String> taken) {
        String base = clean(raw);
        if (base.isEmpty()) {
            base = "COL_" + (index + 1);
        }
        if (!Character.isLetter(base.codePointAt(0))) {
            base = "C_" + base;
        }
        base = finish(base);
        String name = base;
        for (int n = 2; taken.contains(name); n++) {
            String suffix = "_" + n;
            name = cut(base, MAX_LENGTH - suffix.length()) + suffix;
        }
        taken.add(name);
        return name;
    }

    /** 파일 이름(확장자 제외)을 테이블 이름으로. */
    public static String tableName(String fileName) {
        String stem = fileName == null ? "" : fileName;
        int dot = stem.lastIndexOf('.');
        if (dot >= 0) {
            stem = stem.substring(0, dot);
        }
        String base = clean(stem);
        if (base.isEmpty()) {
            return "IMPORTED";
        }
        if (!Character.isLetter(base.codePointAt(0))) {
            base = "T_" + base;
        }
        return finish(base);
    }

    private static String finish(String base) {
        String name = cut(base, MAX_LENGTH);
        if (RESERVED.contains(name)) {
            name = cut(name, MAX_LENGTH - 1) + "_";
        }
        return name;
    }

    private static String clean(String raw) {
        if (raw == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        raw.strip().codePoints().forEach(cp -> {
            if (Character.isLetterOrDigit(cp) || cp == '_') {
                sb.appendCodePoint(cp);
            } else {
                sb.append('_');
            }
        });
        String s = sb.toString().replaceAll("_+", "_").replaceAll("^_|_$", "");
        return s.toUpperCase(Locale.ROOT);
    }

    private static String cut(String s, int max) {
        if (s.codePointCount(0, s.length()) <= max) {
            return s;
        }
        return s.substring(0, s.offsetByCodePoints(0, max));
    }
}
