package dev.sqlvisual.api;

import dev.sqlvisual.engine.SqlEngineException;

import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 타이핑 중 미리 실행할 WHERE 조건을 검사한다. 조건은 사용자가 쓴 그대로 DB에 보내므로,
 * 데이터를 바꿀 수 있는 것과 감싼 괄호 밖으로 빠져나가는 것은 실행하지 않는다.
 * 문자열('…'), 따옴표 이름("…"), 주석 속 글자는 검사하지 않는다.
 */
final class WhereGuard {

    static final String PREFIX = "입력 중에는 미리 실행하지 않는 조건입니다: ";

    /** 데이터나 구조, 트랜잭션을 바꾸는 단어와 부작용 있는 함수. H2는 FINAL TABLE (DELETE …)로 조회 안에서도 DML을 쓸 수 있다. */
    private static final Set<String> FORBIDDEN = Set.of(
            "INSERT", "UPDATE", "DELETE", "MERGE", "DROP", "CREATE", "ALTER", "TRUNCATE", "GRANT", "REVOKE",
            "COMMIT", "ROLLBACK", "EXECUTE", "CALL", "NEXTVAL", "CSVWRITE", "FILE_WRITE", "LINK_SCHEMA",
            "CANCEL_SESSION", "ABORT_SESSION");

    private static final Pattern WORD = Pattern.compile("[\\p{L}_][\\p{L}\\p{N}_$#]*");
    private static final Pattern ALIAS = Pattern.compile("[\\p{L}_][\\p{L}\\p{N}_$#]*|\"[^\"]+\"");

    private WhereGuard() {
    }

    static void check(String where) {
        String code = codeOnly(where);
        if (code.indexOf(';') >= 0) {
            throw reject(";");
        }
        int depth = 0;
        for (char ch : code.toCharArray()) {
            if (ch == '(') {
                depth++;
            } else if (ch == ')' && --depth < 0) {
                throw reject("괄호");
            }
        }
        if (depth != 0) {
            throw reject("괄호");
        }
        Matcher m = WORD.matcher(code);
        String prev2 = "";
        String prev = "";
        while (m.find()) {
            String w = m.group().toUpperCase(Locale.ROOT);
            if (FORBIDDEN.contains(w) || w.startsWith("DBMS_") || w.startsWith("UTL_")) {
                throw reject(w);
            }
            if (prev2.equals("NEXT") && prev.equals("VALUE") && w.equals("FOR")) {
                throw reject("NEXT VALUE FOR");
            }
            prev2 = prev;
            prev = w;
        }
    }

    /** 별칭(또는 테이블을 부르는 이름)이 이름 형태인지 확인한다. */
    static String alias(String alias) {
        if (alias == null || !ALIAS.matcher(alias).matches()) {
            throw new SqlEngineException("별칭은 이름 형태여야 합니다");
        }
        return alias;
    }

    private static SqlEngineException reject(String what) {
        return new SqlEngineException(PREFIX + what);
    }

    /** 문자열·따옴표 이름·주석을 공백으로 바꾼 코드 부분. */
    static String codeOnly(String sql) {
        StringBuilder out = new StringBuilder(sql.length());
        int i = 0;
        int n = sql.length();
        while (i < n) {
            char c = sql.charAt(i);
            if (c == '\'' || c == '"') {
                int j = i + 1;
                while (j < n) {
                    if (sql.charAt(j) == c) {
                        if (j + 1 < n && sql.charAt(j + 1) == c) {
                            j += 2;
                            continue;
                        }
                        break;
                    }
                    j++;
                }
                out.append(" ".repeat(Math.min(j + 1, n) - i));
                i = j + 1;
            } else if (c == '-' && i + 1 < n && sql.charAt(i + 1) == '-') {
                int j = sql.indexOf('\n', i);
                j = j < 0 ? n : j;
                out.append(" ".repeat(j - i));
                i = j;
            } else if (c == '/' && i + 1 < n && sql.charAt(i + 1) == '*') {
                int j = sql.indexOf("*/", i + 2);
                j = j < 0 ? n : j + 2;
                out.append(" ".repeat(j - i));
                i = j;
            } else {
                out.append(c);
                i++;
            }
        }
        return out.toString();
    }
}
