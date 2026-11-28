package dev.sqlvisual.api;

import dev.sqlvisual.engine.EngineManager;
import dev.sqlvisual.engine.Plan;
import dev.sqlvisual.engine.SqlEngineException;
import org.springframework.stereotype.Service;

import java.util.regex.Pattern;

/**
 * 실제 실행 계획: 문장을 실제로 실행해 DB가 쓴 계획(실제 행 수 등)을 DB가 준 그대로 돌려준다.
 * 조회와 INSERT·UPDATE·DELETE·MERGE 한 문장만 받는다. 데이터를 바꾸는 문장은 실행한 뒤 되돌린다.
 */
@Service
public class ExplainService {

    private static final Pattern START = Pattern.compile(
            "^(?:\\s|--[^\\n]*\\n|/\\*.*?\\*/)*(?:(SELECT|WITH|VALUES|INSERT|UPDATE|DELETE|MERGE)\\b|\\()",
            Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

    private static final Pattern NEXTVAL = Pattern.compile("\\.\\s*NEXTVAL\\b|\\bnextval\\s*\\(", Pattern.CASE_INSENSITIVE);

    private final EngineManager manager;

    public ExplainService(EngineManager manager) {
        this.manager = manager;
    }

    public Plan explain(String sql) {
        String text = sql == null ? "" : sql.strip();
        while (text.endsWith(";")) {
            text = text.substring(0, text.length() - 1).strip();
        }
        if (text.isEmpty()) {
            throw new SqlEngineException("실행 계획을 볼 문장이 없습니다");
        }
        java.util.regex.Matcher m = START.matcher(text);
        if (!m.find()) {
            throw new SqlEngineException("실행 계획은 조회와 INSERT·UPDATE·DELETE·MERGE 문장만 볼 수 있습니다");
        }
        if (hasSeparator(text)) {
            throw new SqlEngineException("실행 계획은 한 문장씩 볼 수 있습니다");
        }
        String keyword = m.group(1) == null ? "SELECT" : m.group(1).toUpperCase(java.util.Locale.ROOT);
        boolean changesData = switch (keyword) {
            case "INSERT", "UPDATE", "DELETE", "MERGE" -> true;
            default -> false;
        };
        Plan plan = manager.current().explain(text, changesData);
        if (changesData && NEXTVAL.matcher(text).find()) {
            plan = plan.withNotes(java.util.List.of("시퀀스 번호(NEXTVAL)는 되돌려지지 않아 다음 번호로 넘어갔습니다"));
        }
        return plan;
    }

    /** 문자열·따옴표 이름·주석 밖의 세미콜론이 있는지 */
    static boolean hasSeparator(String text) {
        int i = 0;
        while (i < text.length()) {
            char c = text.charAt(i);
            if (c == '\'' || c == '"') {
                int close = text.indexOf(c, i + 1);
                while (close >= 0 && c == '\'' && close + 1 < text.length() && text.charAt(close + 1) == '\'') {
                    close = text.indexOf(c, close + 2);
                }
                if (close < 0) {
                    return false;
                }
                i = close + 1;
            } else if (c == '-' && i + 1 < text.length() && text.charAt(i + 1) == '-') {
                int nl = text.indexOf('\n', i);
                if (nl < 0) {
                    return false;
                }
                i = nl + 1;
            } else if (c == '/' && i + 1 < text.length() && text.charAt(i + 1) == '*') {
                int close = text.indexOf("*/", i + 2);
                if (close < 0) {
                    return false;
                }
                i = close + 2;
            } else if (c == ';') {
                return true;
            } else {
                i++;
            }
        }
        return false;
    }
}
