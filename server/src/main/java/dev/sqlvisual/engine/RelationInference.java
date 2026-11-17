package dev.sqlvisual.engine;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 값으로 관계를 추정한다. 부모 컬럼은 값이 모두 다르고, 자식 컬럼의 고유값 90% 이상이 부모 값에 있어야 한다.
 * 자식 컬럼 하나에는 부모를 하나만 붙인다(이름이 더 잘 맞는 후보, 일치율이 높은 후보 순).
 */
public final class RelationInference {

    static final double MIN_RATE = 0.9;
    static final int MAX_COLUMNS_FOR_UNNAMED = 60;
    static final int MAX_CHECKS = 200;
    static final int TIMEOUT_SECONDS = 5;

    private enum Category { NUMBER, TEXT }

    private record Col(String table, String column, Category category) {
        Relation.Endpoint endpoint() {
            return new Relation.Endpoint(table, column);
        }
    }

    private record Stats(long nonNull, long distinct) {
        boolean unique() {
            return nonNull > 0 && nonNull == distinct;
        }
    }

    private RelationInference() {
    }

    public static List<Relation> infer(SqlEngine engine, List<TableInfo> tables, Set<String> skipIds) {
        List<Col> cols = new ArrayList<>();
        for (TableInfo t : tables) {
            for (TableInfo.Column c : t.columns()) {
                Category cat = category(c.type());
                if (cat != null) {
                    cols.add(new Col(t.name(), c.name(), cat));
                }
            }
        }
        Map<Col, Stats> stats = new HashMap<>();
        for (Col c : cols) {
            Stats s = stats(engine, c);
            if (s != null) {
                stats.put(c, s);
            }
        }
        boolean checkUnnamed = cols.size() <= MAX_COLUMNS_FOR_UNNAMED;
        int checks = 0;
        List<Relation> found = new ArrayList<>();
        Set<String> pairs = new HashSet<>();
        for (Col child : cols) {
            Stats cs = stats.get(child);
            if (cs == null || cs.distinct() < 2) {
                continue;
            }
            List<Col> parents = new ArrayList<>();
            for (Col p : cols) {
                Stats ps = stats.get(p);
                if (p.table().equals(child.table()) || p.category() != child.category() || ps == null || !ps.unique()) {
                    continue;
                }
                if (cs.distinct() * MIN_RATE > ps.distinct()) {
                    continue; // 부모 값이 너무 적어 90%를 채울 수 없다.
                }
                int score = nameScore(child, p);
                if (score == 0 && owns(child) && !owns(p)) {
                    continue; // 자식 쪽 테이블 이름이 컬럼의 주인(CUSTOMERS.CUSTOMER_ID)이면 방향이 반대다.
                }
                if (score == 2 && (!checkUnnamed || !looksLikeReference(child))) {
                    continue; // 이름이 안 맞는 숫자 컬럼(수량·금액)은 작은 키 값과 우연히 겹친다.
                }
                parents.add(p);
            }
            parents.sort(Comparator.comparingInt((Col p) -> nameScore(child, p))
                    .thenComparingLong(p -> stats.get(p).distinct())
                    .thenComparing(Col::table).thenComparing(Col::column));

            Relation best = null;
            int bestScore = -1;
            long bestParentDistinct = Long.MAX_VALUE;
            for (Col p : parents) {
                int score = nameScore(child, p);
                if (best != null && score > bestScore) {
                    break; // 이름이 더 잘 맞는 후보에서 이미 찾았다.
                }
                String id = Relation.idOf(child.endpoint(), p.endpoint());
                if (skipIds.contains(id) || pairs.contains(Relation.idOf(p.endpoint(), child.endpoint()))) {
                    continue;
                }
                if (checks++ >= MAX_CHECKS) {
                    break;
                }
                Double rate = rate(engine, child, p);
                if (rate == null || rate < MIN_RATE) {
                    continue;
                }
                long pd = stats.get(p).distinct();
                if (best == null || rate > best.matchRate() || (rate.equals(best.matchRate()) && pd < bestParentDistinct)) {
                    best = Relation.of(child.endpoint(), p.endpoint(), Relation.Kind.INFERRED, rate);
                    bestScore = score;
                    bestParentDistinct = pd;
                }
            }
            if (best != null) {
                found.add(best);
                pairs.add(best.id());
            }
        }
        found.sort(Comparator.comparing(Relation::id));
        return found;
    }

    /** 0: 이름이 같음, 1: 이름이 이어짐(CUSTOMER_ID ↔ ID, PROD ↔ PRODUCTS), 2: 관계없음. */
    static int nameScore(Col child, Col parent) {
        String c = child.column().toUpperCase(Locale.ROOT);
        String p = parent.column().toUpperCase(Locale.ROOT);
        String pt = parent.table().toUpperCase(Locale.ROOT);
        if (c.equals(p)) {
            return 0;
        }
        if (c.endsWith("_" + p) || c.equals(pt + "_" + p) || singular(pt).equals(stem(c))) {
            return 1;
        }
        String s = stem(c);
        if (s.length() >= 3 && pt.startsWith(s)) {
            return 1;
        }
        return 2;
    }

    /** 테이블 이름이 컬럼 이름의 앞부분을 담고 있는가(CUSTOMERS ↔ CUSTOMER_ID). */
    static boolean owns(Col c) {
        String stem = stem(c.column().toUpperCase(Locale.ROOT));
        if (stem.equals(c.column().toUpperCase(Locale.ROOT)) || stem.length() < 3) {
            return false;
        }
        return c.table().toUpperCase(Locale.ROOT).contains(stem);
    }

    /** 이름이 안 맞는 후보까지 볼 자식 컬럼: 문자 컬럼이거나 이름이 ID·번호·코드처럼 보이는 숫자 컬럼. */
    static boolean looksLikeReference(Col child) {
        if (child.category() == Category.TEXT) {
            return true;
        }
        String c = child.column().toUpperCase(Locale.ROOT);
        return !stem(c).equals(c) || List.of("ID", "NO", "CODE", "CD", "KEY").contains(c);
    }

    private static String stem(String name) {
        for (String suffix : List.of("_ID", "_NO", "_CODE", "_CD", "_KEY")) {
            if (name.endsWith(suffix) && name.length() > suffix.length()) {
                return name.substring(0, name.length() - suffix.length());
            }
        }
        return name;
    }

    private static String singular(String table) {
        if (table.endsWith("IES")) {
            return table.substring(0, table.length() - 3) + "Y";
        }
        if (table.endsWith("S")) {
            return table.substring(0, table.length() - 1);
        }
        return table;
    }

    private static Category category(String type) {
        if (type == null) {
            return null;
        }
        String t = type.toUpperCase(Locale.ROOT);
        if (t.contains("CLOB") || t.contains("BLOB")) {
            return null;
        }
        for (String n : List.of("INT", "NUMBER", "NUMERIC", "DECIMAL", "DECFLOAT", "DOUBLE", "FLOAT", "REAL")) {
            if (t.contains(n)) {
                return Category.NUMBER;
            }
        }
        if (t.contains("CHAR") || t.contains("TEXT") || t.contains("STRING")) {
            return Category.TEXT;
        }
        return null;
    }

    private static Stats stats(SqlEngine engine, Col c) {
        String sql = "SELECT COUNT(%s), COUNT(DISTINCT %s) FROM %s"
                .formatted(q(c.column()), q(c.column()), q(c.table()));
        try {
            List<Object> row = engine.execute(sql, 1, TIMEOUT_SECONDS).rows().get(0);
            return new Stats(num(row.get(0)), num(row.get(1)));
        } catch (SqlEngineException e) {
            return null;
        }
    }

    private static Double rate(SqlEngine engine, Col child, Col parent) {
        String sql = ("SELECT COUNT(DISTINCT c.%s), COUNT(DISTINCT CASE WHEN p.pk IS NOT NULL THEN c.%s END) "
                + "FROM %s c LEFT JOIN (SELECT DISTINCT %s AS pk FROM %s) p ON c.%s = p.pk")
                .formatted(q(child.column()), q(child.column()), q(child.table()), q(parent.column()),
                        q(parent.table()), q(child.column()));
        try {
            List<Object> row = engine.execute(sql, 1, TIMEOUT_SECONDS).rows().get(0);
            long total = num(row.get(0));
            if (total == 0) {
                return null;
            }
            return Math.round(num(row.get(1)) * 1000.0 / total) / 1000.0;
        } catch (SqlEngineException e) {
            return null;
        }
    }

    private static long num(Object v) {
        if (v instanceof Number n) {
            return n.longValue();
        }
        return v == null ? 0 : Long.parseLong(v.toString());
    }

    private static String q(String name) {
        return JdbcEngine.quote(name);
    }
}
