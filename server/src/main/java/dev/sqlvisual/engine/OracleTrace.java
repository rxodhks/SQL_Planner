package dev.sqlvisual.engine;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 오라클 SQL 트레이스(10046) 원본에서 한 문장의 줄들을 모아, TKPROF가 하는 방식 그대로 합쳐 TKPROF 형식으로 보인다.
 * 숫자는 트레이스에 적힌 값이다: PARSE/EXEC/FETCH 줄의 c(CPU), e(경과), p(디스크), cr(일관 읽기), cu(현재 읽기), r(행)을
 * 호출 종류마다 더하고, 시간은 마이크로초를 TKPROF처럼 초 단위 소수 둘째 자리로 보인다.
 * Row Source Operation은 STAT 줄의 cnt와 op를 글자 그대로, WAIT 줄은 이벤트마다 횟수·최대·합계를 보인다.
 */
public final class OracleTrace {

    private static final Pattern PARSING = Pattern.compile("^PARSING IN CURSOR #(\\d+) .*?\\buid=(\\d+)");
    private static final Pattern SQL_ID = Pattern.compile("\\bsqlid='([^']*)'");
    private static final Pattern STARTS = Pattern.compile(" str=(\\d+)");
    private static final Pattern TIME = Pattern.compile("time=\\d+(?: \\w+=\\d+)* us");
    private static final Pattern CALL = Pattern.compile("^(PARSE|EXEC|FETCH) #(\\d+):(.*)$");
    private static final Pattern WAIT = Pattern.compile("^WAIT #(\\d+): nam='(.*?)' ela= *(\\d+)");
    private static final Pattern STAT = Pattern.compile("^STAT #(\\d+) id=(\\d+) cnt=(\\d+) pid=(\\d+) .*?op='(.*)'$");
    private static final Pattern CLOSE = Pattern.compile("^CLOSE #(\\d+):");
    private static final String STARS = "*".repeat(80);

    private OracleTrace() {
    }

    /** 호출 종류(Parse/Execute/Fetch) 하나의 합계 */
    private static final class Calls {
        long count, cpu, elapsed, disk, query, current, rows, misses;

        void add(Map<String, Long> v) {
            count++;
            cpu += v.getOrDefault("c", 0L);
            elapsed += v.getOrDefault("e", 0L);
            disk += v.getOrDefault("p", 0L);
            query += v.getOrDefault("cr", 0L);
            current += v.getOrDefault("cu", 0L);
            rows += v.getOrDefault("r", 0L);
            misses += v.getOrDefault("mis", 0L);
        }

        void add(Calls o) {
            count += o.count;
            cpu += o.cpu;
            elapsed += o.elapsed;
            disk += o.disk;
            query += o.query;
            current += o.current;
            rows += o.rows;
        }
    }

    private record Stat(int id, long cnt, int pid, String op) {
    }

    private static final class Waits {
        long times, max, total;
    }

    /** tag(이번 실행만의 주석)가 든 문장의 TKPROF 형식 보고서. 그런 문장이 트레이스에 없으면 오류. */
    public static String report(List<String> trace, String tag) {
        List<String> text = new ArrayList<>();
        Map<String, Calls> calls = new LinkedHashMap<>();
        calls.put("PARSE", new Calls());
        calls.put("EXEC", new Calls());
        calls.put("FETCH", new Calls());
        Map<String, Waits> waits = new LinkedHashMap<>();
        List<List<Stat>> executions = new ArrayList<>(); // 실행마다 찍힌 STAT 묶음
        long og = -1;
        long plh = -1;
        String uid = null;
        String sqlId = null;

        String cursor = null; // 이 문장이 지금 쓰는 커서 번호(다른 문장이 같은 번호를 다시 쓰면 끝)
        boolean found = false;
        for (int i = 0; i < trace.size(); i++) {
            String line = strip(trace.get(i));
            Matcher m = PARSING.matcher(line);
            if (m.find()) {
                List<String> body = new ArrayList<>();
                int j = i + 1;
                while (j < trace.size() && !strip(trace.get(j)).equals("END OF STMT")) {
                    body.add(strip(trace.get(j)));
                    j++;
                }
                if (!found && String.join("\n", body).contains(tag)) {
                    found = true;
                    cursor = m.group(1);
                    uid = m.group(2);
                    Matcher id = SQL_ID.matcher(line);
                    sqlId = id.find() ? id.group(1) : null;
                    text = trimBlank(body);
                } else if (m.group(1).equals(cursor)) {
                    cursor = null; // 같은 번호를 다른 문장이 다시 쓴다
                }
                i = j;
                continue;
            }
            if (cursor == null) {
                continue;
            }
            if ((m = CALL.matcher(line)).find() && m.group(2).equals(cursor)) {
                Map<String, Long> v = values(m.group(3));
                if (v.getOrDefault("dep", 0L) != 0) {
                    continue;
                }
                calls.get(m.group(1)).add(v);
                if (og < 0 && v.containsKey("og")) {
                    og = v.get("og");
                }
                if (plh < 0 && v.containsKey("plh")) {
                    plh = v.get("plh");
                }
            } else if ((m = WAIT.matcher(line)).find() && m.group(1).equals(cursor)) {
                Waits w = waits.computeIfAbsent(m.group(2), k -> new Waits());
                long ela = Long.parseLong(m.group(3));
                w.times++;
                w.total += ela;
                w.max = Math.max(w.max, ela);
            } else if ((m = STAT.matcher(line)).find() && m.group(1).equals(cursor)) {
                int id = Integer.parseInt(m.group(2));
                if (id == 1 || executions.isEmpty()) {
                    executions.add(new ArrayList<>()); // id=1부터 다시 찍히면 다음 실행의 통계
                }
                executions.get(executions.size() - 1).add(new Stat(id, Long.parseLong(m.group(3)), Integer.parseInt(m.group(4)), m.group(5)));
            } else if ((m = CLOSE.matcher(line)).find() && m.group(1).equals(cursor)) {
                cursor = null;
            }
        }
        if (!found) {
            throw new SqlEngineException("SQL 트레이스에서 방금 실행한 문장(" + tag + ")을 찾지 못했습니다");
        }

        List<String> out = new ArrayList<>();
        out.add(STARS);
        out.add("");
        if (sqlId != null) {
            out.add("SQL ID: " + sqlId + " Plan Hash: " + (plh < 0 ? 0 : plh));
            out.add("");
        }
        out.addAll(text);
        out.add("");
        out.add(callLine("call", "count", "cpu", "elapsed", "disk", "query", "current", "rows"));
        String dashes = callLine("-------", "------", "--------", "----------", "----------", "----------", "----------", "----------");
        out.add(dashes);
        Calls total = new Calls();
        String[] names = {"Parse", "Execute", "Fetch"};
        int n = 0;
        for (Calls c : calls.values()) {
            out.add(callRow(names[n++], c));
            total.add(c);
        }
        out.add(dashes);
        out.add(callRow("total", total));
        out.add("");
        Calls parse = calls.get("PARSE");
        Calls exec = calls.get("EXEC");
        if (parse.count > 0) {
            out.add("Misses in library cache during parse: " + parse.misses);
        }
        if (exec.misses > 0) {
            out.add("Misses in library cache during execute: " + exec.misses);
        }
        if (og >= 0) {
            out.add("Optimizer mode: " + optimizerMode(og));
        }
        out.add("Parsing user id: " + uid);
        if (!executions.isEmpty()) {
            out.add("Number of plan statistics captured: " + executions.size());
            out.add("");
            out.add("Rows (1st) Rows (avg) Rows (max)  Row Source Operation");
            out.add("---------- ---------- ----------  ---------------------------------------------------");
            Map<Integer, Integer> depth = new HashMap<>();
            for (Stat s : executions.get(0)) {
                int d = s.pid() == 0 ? 0 : depth.getOrDefault(s.pid(), 0) + 1;
                depth.put(s.id(), d);
                long sum = 0, max = 0, seen = 0;
                for (List<Stat> run : executions) {
                    for (Stat r : run) {
                        if (r.id() == s.id()) {
                            sum += r.cnt();
                            max = Math.max(max, r.cnt());
                            seen++;
                        }
                    }
                }
                long avg = seen == 0 ? 0 : Math.round((double) sum / seen);
                out.add(String.format(Locale.ROOT, "%10d %10d %10d  %s%s", s.cnt(), avg, max, " ".repeat(d), operation(s.op())));
            }
        }
        if (!waits.isEmpty()) {
            out.add("");
            out.add("");
            out.add("Elapsed times include waiting on following events:");
            out.add(waitLine("Event waited on", "Times", "Max. Wait", "Total Waited"));
            out.add(waitLine("-".repeat(40), "Waited", "-".repeat(10), "-".repeat(12)));
            waits.forEach((name, w) -> out.add(waitLine(name, Long.toString(w.times), seconds(w.max), seconds(w.total))));
        }
        out.add(STARS);
        return String.join("\n", out);
    }

    /** 최신 TKPROF처럼 트레이스의 str=N을 starts=N으로, time 뒤에 둔다(값은 그대로) */
    private static String operation(String op) {
        Matcher str = STARTS.matcher(op);
        if (!str.find()) {
            return op;
        }
        String starts = str.group(1);
        String without = str.replaceFirst("");
        Matcher time = TIME.matcher(without);
        if (!time.find()) {
            return op;
        }
        return without.substring(0, time.end()) + " starts=" + starts + without.substring(time.end());
    }

    /** SQL 글 앞뒤의 빈 줄은 뺀다(트레이스 한 줄 끝의 줄바꿈이 빈 줄로 읽힌 것) */
    private static List<String> trimBlank(List<String> lines) {
        int from = 0, to = lines.size();
        while (from < to && lines.get(from).isBlank()) {
            from++;
        }
        while (to > from && lines.get(to - 1).isBlank()) {
            to--;
        }
        return new ArrayList<>(lines.subList(from, to));
    }

    private static String strip(String s) {
        return s == null ? "" : s.stripTrailing();
    }

    private static Map<String, Long> values(String csv) {
        Map<String, Long> v = new HashMap<>();
        for (String part : csv.split(",")) {
            int eq = part.indexOf('=');
            if (eq > 0) {
                try {
                    v.put(part.substring(0, eq).trim(), Long.parseLong(part.substring(eq + 1).trim()));
                } catch (NumberFormatException ignored) {
                    // 숫자가 아닌 값은 쓰지 않는다
                }
            }
        }
        return v;
    }

    private static String callLine(String a, String b, String c, String d, String e, String f, String g, String h) {
        return String.format(Locale.ROOT, "%-7s %6s  %8s %10s %10s %10s %10s  %10s", a, b, c, d, e, f, g, h);
    }

    private static String callRow(String name, Calls c) {
        return callLine(name, Long.toString(c.count), seconds(c.cpu), seconds(c.elapsed), Long.toString(c.disk),
                Long.toString(c.query), Long.toString(c.current), Long.toString(c.rows));
    }

    private static String waitLine(String a, String b, String c, String d) {
        return String.format(Locale.ROOT, "  %-40s %8s %11s %13s", a, b, c, d);
    }

    /** 마이크로초 → 초, 소수 둘째 자리 */
    private static String seconds(long micros) {
        return BigDecimal.valueOf(micros).movePointLeft(6).setScale(2, RoundingMode.HALF_UP).toPlainString();
    }

    private static String optimizerMode(long og) {
        return switch ((int) og) {
            case 1 -> "ALL_ROWS";
            case 2 -> "FIRST_ROWS";
            case 3 -> "RULE";
            case 4 -> "CHOOSE";
            default -> Long.toString(og);
        };
    }
}
