package dev.sqlvisual.engine;

import java.math.BigDecimal;
import java.sql.Clob;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/** JDBC로 동작하는 엔진의 공통 구현. 하위 클래스는 접속 URL만 정한다. */
public abstract class JdbcEngine implements SqlEngine {

    private static final String NOT_CONNECTED = "먼저 데이터베이스에 연결하세요";
    private static final String EMPTY_SQL = "실행할 SQL이 없습니다";

    private Connection connection;

    protected abstract String jdbcUrl(ConnectionInfo info);

    /** 실제 연결을 연다. 내장 엔진은 계정 없이 열도록 바꾼다. */
    protected Connection open(ConnectionInfo info) throws SQLException {
        return DriverManager.getConnection(jdbcUrl(info), info.username(), info.password());
    }

    @Override
    public synchronized void connect(ConnectionInfo info) {
        disconnect();
        try {
            Connection c = open(info);
            c.setAutoCommit(false);
            connection = c;
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    @Override
    public synchronized void disconnect() {
        if (connection == null) {
            return;
        }
        try {
            connection.rollback();
            connection.close();
        } catch (SQLException ignored) {
            // 이미 끊긴 연결이면 닫기만 실패한다. 상태는 아래에서 지운다.
        } finally {
            connection = null;
        }
    }

    @Override
    public synchronized boolean isConnected() {
        return connection != null;
    }

    @Override
    public synchronized QueryResult execute(String sql, int maxRows) {
        Connection c = requireConnection();
        String statementText = stripTrailingSemicolon(sql == null ? "" : sql);
        if (statementText.isEmpty()) {
            throw new SqlEngineException(EMPTY_SQL);
        }
        long started = System.nanoTime();
        try (Statement st = c.createStatement()) {
            try {
                st.setMaxRows(maxRows + 1);
            } catch (SQLException unsupported) {
                // 일부 드라이버(DuckDB)는 지원하지 않는다. 읽을 때 maxRows에서 멈추므로 괜찮다.
            }
            boolean isQuery = st.execute(statementText);
            if (!isQuery) {
                int count = Math.max(st.getUpdateCount(), 0);
                return new QueryResult(List.of(), List.of(), false, count, elapsedMs(started));
            }
            try (ResultSet rs = st.getResultSet()) {
                return readResult(rs, maxRows, started);
            }
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    @Override
    public synchronized void commit() {
        try {
            requireConnection().commit();
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    @Override
    public synchronized void rollback() {
        try {
            requireConnection().rollback();
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    /** 끝의 공백과 세미콜론을 지운다. END;로 끝나는 PL/SQL 블록은 그대로 둔다. */
    static String stripTrailingSemicolon(String sql) {
        String s = sql.strip();
        if (s.toUpperCase(Locale.ROOT).matches("(?s).*\\bEND\\s*;$")) {
            return s;
        }
        while (s.endsWith(";")) {
            s = s.substring(0, s.length() - 1).strip();
        }
        return s;
    }

    private Connection requireConnection() {
        if (connection == null) {
            throw new SqlEngineException(NOT_CONNECTED);
        }
        return connection;
    }

    private static QueryResult readResult(ResultSet rs, int maxRows, long started) throws SQLException {
        ResultSetMetaData meta = rs.getMetaData();
        int n = meta.getColumnCount();
        List<String> columns = new ArrayList<>(n);
        for (int i = 1; i <= n; i++) {
            columns.add(meta.getColumnLabel(i));
        }
        List<List<Object>> rows = new ArrayList<>();
        boolean truncated = false;
        while (rs.next()) {
            if (rows.size() == maxRows) {
                truncated = true;
                break;
            }
            Object[] row = new Object[n];
            for (int i = 1; i <= n; i++) {
                row[i - 1] = readValue(rs, i, meta.getColumnType(i));
            }
            rows.add(Arrays.asList(row));
        }
        return new QueryResult(columns, rows, truncated, null, elapsedMs(started));
    }

    private static Object readValue(ResultSet rs, int i, int type) throws SQLException {
        switch (type) {
            case Types.DATE -> {
                // 오라클 DATE는 시각까지 담아 Timestamp로, DuckDB DATE는 LocalDate로 온다.
                Object v = rs.getObject(i);
                if (v instanceof Timestamp ts) {
                    return DateTimeFormatter.ISO_LOCAL_DATE_TIME.format(ts.toLocalDateTime());
                }
                if (v instanceof java.sql.Date d) {
                    return d.toLocalDate().toString();
                }
                return v == null ? null : v.toString();
            }
            case Types.TIMESTAMP -> {
                Timestamp t = rs.getTimestamp(i);
                return t == null ? null : DateTimeFormatter.ISO_LOCAL_DATE_TIME.format(t.toLocalDateTime());
            }
            case Types.TIMESTAMP_WITH_TIMEZONE -> {
                OffsetDateTime t = rs.getObject(i, OffsetDateTime.class);
                return t == null ? null : DateTimeFormatter.ISO_OFFSET_DATE_TIME.format(t);
            }
            case Types.TIME, Types.TIME_WITH_TIMEZONE -> {
                return rs.getString(i);
            }
            case Types.CLOB, Types.NCLOB -> {
                Clob clob = rs.getClob(i);
                return clob == null ? null : clob.getSubString(1, (int) clob.length());
            }
            default -> {
                return toJsonValue(rs.getObject(i));
            }
        }
    }

    private static Object toJsonValue(Object v) {
        if (v == null || v instanceof String || v instanceof Boolean) {
            return v;
        }
        if (v instanceof Integer || v instanceof Long || v instanceof Short || v instanceof Byte
                || v instanceof Double || v instanceof Float) {
            return v;
        }
        if (v instanceof BigDecimal d) {
            BigDecimal s = d.signum() == 0 ? BigDecimal.ZERO : d.stripTrailingZeros();
            if (s.scale() <= 0 && s.precision() - s.scale() <= 15) {
                return s.longValueExact();
            }
            return s.toPlainString();
        }
        if (v instanceof Clob clob) {
            try {
                return clob.getSubString(1, (int) clob.length());
            } catch (SQLException e) {
                return null;
            }
        }
        return v.toString();
    }

    private static long elapsedMs(long started) {
        return (System.nanoTime() - started) / 1_000_000;
    }
}
