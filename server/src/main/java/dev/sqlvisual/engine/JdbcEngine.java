package dev.sqlvisual.engine;

import dev.sqlvisual.csv.ColumnType;
import dev.sqlvisual.csv.CsvColumn;
import dev.sqlvisual.csv.ValueConverter;

import java.math.BigDecimal;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.Comparator;
import java.util.Iterator;
import java.util.Map;
import java.sql.Blob;
import java.sql.CallableStatement;
import java.sql.Clob;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.SQLFeatureNotSupportedException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;

/** JDBC로 동작하는 엔진의 공통 구현. 하위 클래스는 접속 URL만 정한다. */
public abstract class JdbcEngine implements SqlEngine {

    private static final String NOT_CONNECTED = "먼저 데이터베이스에 연결하세요";
    private static final String EMPTY_SQL = "실행할 SQL이 없습니다";

    private Connection connection;
    /**
     * 커밋하지 않은 변경이 있을 수 있는지. 세이브포인트가 없는 DB(DuckDB)에서 되돌리며 미리보기는
     * 트랜잭션 전체를 되돌리므로, 이것이 true이면 사용자의 변경까지 지워지지 않게 거절한다.
     */
    private boolean uncommitted;

    /** 드라이버가 시간 제한(setQueryTimeout)을 지키지 않을 때 시간이 되면 문장을 취소하는 감시자 */
    private static final java.util.concurrent.ScheduledExecutorService WATCHDOG =
            java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "sqlp-query-watchdog");
                t.setDaemon(true);
                return t;
            });

    /** 사용자 실행 중 오류로 DB가 트랜잭션을 취소했을 때 오류 문구 뒤에 붙인다. */
    public static final String CANCELLED_BY_ERROR =
            "이 DB는 실행 중 오류가 나면 트랜잭션 전체를 취소하므로, 커밋하지 않은 변경도 함께 취소되었습니다";

    /** 자동 계산(시간 제한을 둔 조회)을 사용자 트랜잭션과 떼어 실행하는 연결. 필요할 때 연다. */
    private Connection reader;

    /**
     * 실행 중 오류(시간 초과로 멈춘 것 포함)가 나면 트랜잭션 전체가 취소되는 DB인지(DuckDB).
     * 그런 DB에서는 커밋하지 않은 변경이 있는 동안 자동 계산을 따로 연 연결에서 실행하고,
     * 트랜잭션이 취소되면 연결을 다시 쓸 수 있게 롤백한다.
     */
    protected boolean abortsTransactionOnError() {
        return false;
    }

    /** 같은 DB를 보는 두 번째 연결(자동 커밋). abortsTransactionOnError인 엔진만 쓴다. */
    protected Connection openReader(Connection main) throws SQLException {
        throw new SQLException("읽기 연결을 따로 열 수 없습니다");
    }

    /** 오류 뒤 트랜잭션이 취소된 상태인지 확인한다. */
    protected boolean transactionAborted(Connection c) {
        // 멈춘 직후에는 확인 문장도 다른 이유(남은 중단 표시)로 실패할 수 있어 한 번 더 확인한다.
        for (int attempt = 0; attempt < 2; attempt++) {
            try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery("SELECT 1")) {
                return false;
            } catch (SQLException e) {
                String m = e.getMessage() == null ? "" : e.getMessage().toLowerCase(Locale.ROOT);
                if (m.contains("transaction is aborted")) {
                    return true;
                }
            }
        }
        return false;
    }

    private Connection reader(Connection main) throws SQLException {
        if (reader == null || reader.isClosed()) {
            reader = openReader(main);
            reader.setAutoCommit(true);
        }
        return reader;
    }

    private void closeReader() {
        if (reader != null) {
            try {
                reader.close();
            } catch (SQLException ignored) {
                // 닫기만 실패해도 다음에 새로 연다.
            }
            reader = null;
        }
    }

    /** 드라이버가 setQueryTimeout을 지키는지. 지키지 않으면 감시자가 시간이 되면 문장을 취소한다. */
    protected boolean honorsQueryTimeout() {
        return true;
    }

    private static final java.util.regex.Pattern READ_START = java.util.regex.Pattern.compile(
            "(?is)[\\s(]*(SELECT|VALUES|PIVOT|UNPIVOT|FROM|SHOW|DESCRIBE|EXPLAIN|SUMMARIZE|TABLE)\\b.*");
    private static final java.util.regex.Pattern WITH_START = java.util.regex.Pattern.compile("(?is)[\\s(]*WITH\\b.*");
    private static final java.util.regex.Pattern WRITE_WORD = java.util.regex.Pattern.compile(
            "(?i)\\b(INSERT|UPDATE|DELETE|MERGE)\\b");

    /**
     * 이 문장이 데이터를 바꿨을 수 있는지. 행을 돌려주지 않으면 바꾼 것으로 본다. 행을 돌려줘도
     * 조회로 시작하지 않으면(INSERT … RETURNING 등) 바꾼 것으로, WITH로 시작하면 안에 INSERT·UPDATE·DELETE·MERGE가 있을 때 바꾼 것으로 본다.
     */
    static boolean mayChangeData(String sql, boolean returnedRows) {
        if (!returnedRows) {
            return true;
        }
        String text = sql.replaceAll("'(?:[^']|'')*'", "''");
        if (READ_START.matcher(text).matches()) {
            return false;
        }
        if (WITH_START.matcher(text).matches()) {
            return WRITE_WORD.matcher(text).find();
        }
        return true;
    }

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
            prepare(c);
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
        closePaged();
        pagedSql = null;
        pageCache.clear();
        try {
            connection.rollback();
            connection.close();
        } catch (SQLException ignored) {
            // 이미 끊긴 연결이면 닫기만 실패한다. 상태는 아래에서 지운다.
        } finally {
            connection = null;
            uncommitted = false;
            closeReader();
        }
    }

    @Override
    public synchronized boolean isConnected() {
        return connection != null;
    }

    /**
     * 사용자가 실행한 문장. 실행 뒤 DBMS_OUTPUT 출력을 모으고, 프로그램을 만든 문장이면 컴파일 오류를 붙인다.
     * 오류가 나도 그 전까지의 출력은 오류와 함께 돌려준다(다음 실행에 섞이지 않게).
     */
    @Override
    public synchronized QueryResult execute(String sql, int maxRows) {
        return execute(sql, maxRows, List.<BindParam>of());
    }

    @Override
    public synchronized QueryResult execute(String sql, int maxRows, List<BindParam> params) {
        QueryResult r;
        try {
            r = params == null || params.isEmpty() ? execute(sql, maxRows, 0) : run(sql, maxRows, 0, false, params);
        } catch (SqlEngineException e) {
            List<String> out = connection == null ? null : quietOutput(connection);
            throw new SqlEngineException(e.getMessage(), e.getCause(), out);
        }
        Connection c = requireConnection();
        return r.with(quietOutput(c), compileErrorsFor(sql));
    }

    /** 연결 직후 한 번. 오라클은 여기서 DBMS_OUTPUT을 켠다. */
    protected void prepare(Connection c) throws SQLException {
    }

    /** 실행 중 출력한 줄을 꺼낸다. 출력 기능이 없는 엔진은 null. */
    protected List<String> readOutput(Connection c) throws SQLException {
        return null;
    }

    /** 프로그램의 컴파일 오류. 확인할 수 없는 엔진은 null. */
    protected List<CompileError> compileErrors(Connection c, PlsqlObject object) throws SQLException {
        return null;
    }

    synchronized List<CompileError> compileErrorsFor(String sql) {
        PlsqlObject object = PlsqlObject.parse(sql);
        if (object == null) {
            return null;
        }
        try {
            return compileErrors(requireConnection(), object);
        } catch (SQLException e) {
            return null;
        }
    }

    private List<String> quietOutput(Connection c) {
        try {
            return readOutput(c);
        } catch (SQLException e) {
            return null;
        }
    }

    @Override
    public synchronized QueryResult execute(String sql, int maxRows, int timeoutSeconds) {
        boolean aside = timeoutSeconds > 0 && uncommitted && abortsTransactionOnError();
        if (aside) {
            try {
                return run(sql, maxRows, timeoutSeconds, true);
            } catch (SqlTimeoutException e) {
                throw e;
            } catch (SqlEngineException e) {
                // 따로 연 연결은 커밋한 것만 본다. 아직 커밋하지 않은 테이블·컬럼을 찾지 못한 것이면
                // 사용자의 연결에서 다시 실행한다(이름을 찾지 못한 오류는 트랜잭션을 취소하지 않는다).
                if (!notFoundYet(e)) {
                    throw e;
                }
            }
        }
        return run(sql, maxRows, timeoutSeconds, false);
    }

    /**
     * 오라클처럼 실행하면 저절로 커밋되어야 하는데 이 DB는 스스로 커밋하지 않는 문장인지. 맞으면 실행한 뒤 커밋한다.
     */
    protected boolean commitsImplicitly(String sql) {
        return false;
    }

    /** 이 연결에 커밋하지 않은 변경이 있는지 */
    protected synchronized boolean hasUncommitted() {
        return uncommitted;
    }

    @Override
    public synchronized boolean samplesSeeCommittedOnly() {
        return uncommitted && abortsTransactionOnError();
    }

    @Override
    public synchronized QueryResult executeOwn(String sql, int maxRows, int timeoutSeconds) {
        return run(sql, maxRows, timeoutSeconds, false);
    }

    @Override
    public synchronized QueryResult executeOwn(String sql, int maxRows, int timeoutSeconds, List<BindParam> params) {
        return run(sql, maxRows, timeoutSeconds, false, params);
    }

    /** REFCURSOR를 out으로 받을 때의 JDBC 타입(oracle.jdbc.OracleTypes.CURSOR) */
    private static final int CURSOR = -10;

    /** ?자리에 바인드 값을 순서대로 넣고, out인 자리는 받을 타입을 알린다 */
    private static void bindParams(PreparedStatement ps, List<BindParam> params) throws SQLException {
        for (int i = 0; i < params.size(); i++) {
            BindParam p = params.get(i);
            int at = i + 1;
            String type = p.type() == null ? "VARCHAR2" : p.type().toUpperCase(Locale.ROOT);
            if (p.out()) {
                ((CallableStatement) ps).registerOutParameter(at, outType(type));
                continue;
            }
            Object v = p.value();
            switch (type) {
                case "NUMBER" -> {
                    if (v == null || v.toString().isBlank()) {
                        ps.setNull(at, Types.NUMERIC);
                    } else {
                        try {
                            ps.setBigDecimal(at, new BigDecimal(v.toString().trim()));
                        } catch (NumberFormatException e) {
                            throw new SqlEngineException("바인드 변수 값이 숫자가 아닙니다: " + v);
                        }
                    }
                }
                case "BINARY_FLOAT", "BINARY_DOUBLE" -> {
                    if (v == null || v.toString().isBlank()) {
                        ps.setNull(at, Types.DOUBLE);
                    } else {
                        try {
                            ps.setDouble(at, Double.parseDouble(v.toString().trim()));
                        } catch (NumberFormatException e) {
                            throw new SqlEngineException("바인드 변수 값이 숫자가 아닙니다: " + v);
                        }
                    }
                }
                case "CLOB", "NCLOB" -> {
                    if (v == null) {
                        ps.setNull(at, Types.CLOB);
                    } else {
                        ps.setString(at, v.toString());
                    }
                }
                default -> {
                    if (v == null) {
                        ps.setNull(at, Types.VARCHAR);
                    } else {
                        ps.setString(at, v.toString());
                    }
                }
            }
        }
    }

    private static int outType(String type) {
        return switch (type) {
            case "NUMBER" -> Types.NUMERIC;
            case "BINARY_FLOAT", "BINARY_DOUBLE" -> Types.DOUBLE;
            case "CLOB", "NCLOB" -> Types.CLOB;
            case "REFCURSOR" -> CURSOR;
            default -> Types.VARCHAR;
        };
    }

    /** out인 자리의 값을 순서대로. REFCURSOR는 열린 커서의 행을 읽는다(maxRows까지) */
    private List<Object> readOuts(CallableStatement cs, List<BindParam> params, int maxRows, long started) throws SQLException {
        List<Object> out = new ArrayList<>();
        for (int i = 0; i < params.size(); i++) {
            BindParam p = params.get(i);
            if (!p.out()) {
                continue;
            }
            int at = i + 1;
            String type = p.type() == null ? "VARCHAR2" : p.type().toUpperCase(Locale.ROOT);
            switch (type) {
                case "REFCURSOR" -> {
                    Object o = cs.getObject(at);
                    if (o instanceof ResultSet rs) {
                        try (rs) {
                            QueryResult r = readResult(rs, maxRows, started);
                            out.add(Map.of("columns", r.columns(), "rows", r.rows(), "truncated", r.truncated()));
                        }
                    } else {
                        out.add(null);
                    }
                }
                case "NUMBER" -> out.add(toJsonValue(cs.getBigDecimal(at)));
                case "BINARY_FLOAT", "BINARY_DOUBLE" -> {
                    double d = cs.getDouble(at);
                    out.add(cs.wasNull() ? null : d);
                }
                default -> out.add(cs.getString(at));
            }
        }
        return out;
    }

    /** 따로 연 연결이 커밋하지 않은 이름을 찾지 못한 오류인지(DuckDB: Catalog Error·Binder Error) */
    private static boolean notFoundYet(SqlEngineException e) {
        String m = e.getMessage() == null ? "" : e.getMessage().toLowerCase(Locale.ROOT);
        return m.startsWith("catalog error") || m.startsWith("binder error");
    }

    private QueryResult run(String sql, int maxRows, int timeoutSeconds, boolean aside) {
        return run(sql, maxRows, timeoutSeconds, aside, List.of());
    }

    private QueryResult run(String sql, int maxRows, int timeoutSeconds, boolean aside, List<BindParam> params) {
        List<BindParam> binds = params == null ? List.of() : params;
        Connection main = requireConnection();
        String statementText = stripTrailingSemicolon(sql == null ? "" : sql);
        if (statementText.isEmpty()) {
            throw new SqlEngineException(EMPTY_SQL);
        }
        // 시간 제한을 둔 실행은 화면이 스스로 하는 계산(표본)이다. 오류로 트랜잭션이 취소되는 DB에서
        // 커밋하지 않은 변경이 있으면, 그 변경을 건드리지 않게 따로 연 연결에서 실행한다(커밋된 데이터로 계산).
        Connection c;
        try {
            c = aside ? reader(main) : main;
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
        boolean wasUncommitted = uncommitted;
        long started = System.nanoTime();
        java.util.concurrent.atomic.AtomicBoolean stopped = new java.util.concurrent.atomic.AtomicBoolean();
        java.util.concurrent.ScheduledFuture<?> guard = null;
        SQLException failure;
        boolean outs = binds.stream().anyMatch(BindParam::out);
        try (Statement st = binds.isEmpty() ? c.createStatement() : outs ? c.prepareCall(statementText) : c.prepareStatement(statementText)) {
            if (!binds.isEmpty()) {
                bindParams((PreparedStatement) st, binds);
            }
            if (timeoutSeconds > 0) {
                boolean set = false;
                try {
                    st.setQueryTimeout(timeoutSeconds);
                    set = true;
                } catch (SQLException unsupported) {
                    // 시간 제한을 지원하지 않는 드라이버는 아래 감시자가 멈춘다.
                }
                if (!set || !honorsQueryTimeout()) {
                    guard = WATCHDOG.schedule(() -> {
                        stopped.set(true);
                        try {
                            st.cancel();
                        } catch (SQLException ignored) {
                            // 이미 끝난 문장이면 취소할 것이 없다.
                        }
                    }, timeoutSeconds, java.util.concurrent.TimeUnit.SECONDS);
                }
            }
            try {
                st.setMaxRows(maxRows + 1);
            } catch (SQLException unsupported) {
                // 일부 드라이버(DuckDB)는 지원하지 않는다. 읽을 때 maxRows에서 멈추므로 괜찮다.
            }
            boolean isQuery = binds.isEmpty() ? st.execute(statementText) : ((PreparedStatement) st).execute();
            if (!aside && mayChangeData(statementText, isQuery)) {
                uncommitted = true;
            }
            if (!aside && commitsImplicitly(statementText)) {
                c.commit();
                uncommitted = false;
            }
            if (!isQuery) {
                int count = Math.max(st.getUpdateCount(), 0);
                QueryResult done = new QueryResult(List.of(), List.of(), false, count, elapsedMs(started));
                return outs ? done.withBinds(readOuts((CallableStatement) st, binds, maxRows, started)) : done;
            }
            try (ResultSet rs = st.getResultSet()) {
                return readResult(rs, maxRows, started);
            }
        } catch (SQLException e) {
            failure = e;
        } finally {
            if (guard != null) {
                guard.cancel(false);
            }
        }
        // 문장을 닫은 뒤에 확인한다. 오류로 트랜잭션이 취소됐으면 롤백해 연결을 다시 쓸 수 있게 하고,
        // 커밋하지 않은 변경이 있었으면 함께 취소됐다고 알린다.
        boolean lost = false;
        if (!aside && abortsTransactionOnError() && transactionAborted(main)) {
            try {
                main.rollback();
            } catch (SQLException ignored) {
                // 롤백도 안 되면 다음 실행이 같은 오류를 보여 준다.
            }
            lost = wasUncommitted;
            uncommitted = false;
        }
        if (timeoutSeconds > 0 && (stopped.get() || SqlTimeoutException.isTimeout(failure))) {
            throw new SqlTimeoutException(failure);
        }
        throw new SqlEngineException(lost ? failure.getMessage() + "\n" + CANCELLED_BY_ERROR : failure.getMessage(), failure);
    }

    @Override
    public synchronized void commit() {
        try {
            requireConnection().commit();
            uncommitted = false;
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    @Override
    public synchronized void rollback() {
        try {
            requireConnection().rollback();
            uncommitted = false;
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    private static List<String> tableNames(DatabaseMetaData md, String catalog, String schema) throws SQLException {
        List<String> names = new ArrayList<>();
        try (ResultSet rs = md.getTables(catalog, schema, "%", null)) {
            while (rs.next()) {
                String type = rs.getString("TABLE_TYPE");
                String name = rs.getString("TABLE_NAME");
                if (("TABLE".equals(type) || "BASE TABLE".equals(type)) && !name.startsWith("BIN$")) {
                    names.add(name);
                }
            }
        }
        names.sort(Comparator.naturalOrder());
        return names;
    }

    @Override
    public synchronized TableRules rules(String table) {
        Connection c = requireConnection();
        try {
            DatabaseMetaData md = c.getMetaData();
            String catalog = c.getCatalog();
            String schema = c.getSchema();
            List<TableRules.RuleColumn> columns = new ArrayList<>();
            try (ResultSet rs = md.getColumns(catalog, schema, table, "%")) {
                while (rs.next()) {
                    if (!table.equals(rs.getString("TABLE_NAME"))) {
                        continue; // '_'는 LIKE 와일드카드
                    }
                    String def = rs.getString("COLUMN_DEF");
                    String auto = null;
                    try {
                        auto = rs.getString("IS_AUTOINCREMENT");
                    } catch (SQLException ignored) {
                        // 이 열을 주지 않는 드라이버
                    }
                    boolean hasDefault = (def != null && !def.isBlank() && !def.trim().equalsIgnoreCase("NULL"))
                            || "YES".equalsIgnoreCase(auto);
                    columns.add(new TableRules.RuleColumn(rs.getString("COLUMN_NAME"),
                            rs.getInt("NULLABLE") != DatabaseMetaData.columnNoNulls, hasDefault, kindOf(rs.getInt("DATA_TYPE"))));
                }
            }
            if (columns.isEmpty()) {
                return null;
            }
            List<String> primary = new ArrayList<>();
            try (ResultSet rs = md.getPrimaryKeys(catalog, schema, table)) {
                java.util.TreeMap<Integer, String> bySeq = new java.util.TreeMap<>();
                while (rs.next()) {
                    bySeq.put(rs.getInt("KEY_SEQ"), rs.getString("COLUMN_NAME"));
                }
                primary.addAll(bySeq.values());
            } catch (SQLException ignored) {
                // 기본 키 정보를 주지 않는 드라이버
            }
            List<List<String>> unique = uniqueKeys(c, md, catalog, schema, table);
            unique.removeIf(u -> new java.util.HashSet<>(u).equals(new java.util.HashSet<>(primary)));
            return new TableRules(primary, unique, columns); // 커밋하지 않는다
        } catch (SQLException e) {
            return null;
        }
    }

    /** UNIQUE 묶음(기본 키 포함일 수 있다). 오라클은 통계를 다시 모으지 않도록 approximate로 묻는다. */
    protected List<List<String>> uniqueKeys(Connection c, DatabaseMetaData md, String catalog, String schema, String table) {
        java.util.Map<String, java.util.TreeMap<Integer, String>> byIndex = new java.util.LinkedHashMap<>();
        try (ResultSet rs = md.getIndexInfo(catalog, schema, table, true, true)) {
            while (rs.next()) {
                String index = rs.getString("INDEX_NAME");
                String column = rs.getString("COLUMN_NAME");
                if (index == null || column == null || rs.getBoolean("NON_UNIQUE")) {
                    continue;
                }
                byIndex.computeIfAbsent(index, k -> new java.util.TreeMap<>()).put(rs.getInt("ORDINAL_POSITION"), column);
            }
        } catch (SQLException ignored) {
            // 색인 정보를 주지 않는 드라이버
        }
        List<List<String>> out = new ArrayList<>();
        for (var cols : byIndex.values()) {
            out.add(new ArrayList<>(cols.values()));
        }
        return out;
    }

    private static TableRules.Kind kindOf(int sqlType) {
        return switch (sqlType) {
            case java.sql.Types.TINYINT, java.sql.Types.SMALLINT, java.sql.Types.INTEGER, java.sql.Types.BIGINT,
                 java.sql.Types.DECIMAL, java.sql.Types.NUMERIC, java.sql.Types.REAL, java.sql.Types.FLOAT,
                 java.sql.Types.DOUBLE -> TableRules.Kind.NUMBER;
            case java.sql.Types.DATE, java.sql.Types.TIMESTAMP, java.sql.Types.TIMESTAMP_WITH_TIMEZONE -> TableRules.Kind.DATE;
            case java.sql.Types.CHAR, java.sql.Types.VARCHAR, java.sql.Types.NCHAR, java.sql.Types.NVARCHAR,
                 java.sql.Types.LONGVARCHAR, java.sql.Types.CLOB -> TableRules.Kind.TEXT;
            default -> TableRules.Kind.OTHER;
        };
    }

    /** 기본: 준비(prepare)만 하고 실행하지 않는다. H2·DuckDB는 준비할 때 문법과 이름을 확인한다. */
    @Override
    public synchronized void parseOnly(String sql) {
        Connection c = requireConnection();
        try (PreparedStatement ignored = c.prepareStatement(sql)) {
            // 준비만 한다
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    @Override
    public synchronized List<Relation> declaredRelations() {
        Connection c = requireConnection();
        List<Relation> out = new ArrayList<>();
        try {
            DatabaseMetaData md = c.getMetaData();
            String catalog = c.getCatalog();
            String schema = c.getSchema();
            for (String name : tableNames(md, catalog, schema)) {
                try (ResultSet rs = md.getImportedKeys(catalog, schema, name)) {
                    while (rs.next()) {
                        String pkSchema = rs.getString("PKTABLE_SCHEM");
                        if (schema != null && pkSchema != null && !schema.equalsIgnoreCase(pkSchema)) {
                            continue;
                        }
                        out.add(Relation.of(
                                new Relation.Endpoint(rs.getString("FKTABLE_NAME"), rs.getString("FKCOLUMN_NAME")),
                                new Relation.Endpoint(rs.getString("PKTABLE_NAME"), rs.getString("PKCOLUMN_NAME")),
                                Relation.Kind.DECLARED, null));
                    }
                } catch (SQLException unsupported) {
                    // 외래 키 정보를 주지 않는 드라이버(DuckDB 일부 버전)는 건너뛴다.
                }
            }
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
        out.sort(Comparator.comparing(Relation::id));
        return out;
    }

    @Override
    public synchronized List<TableInfo> listTables() {
        Connection c = requireConnection();
        try {
            DatabaseMetaData md = c.getMetaData();
            String catalog = c.getCatalog();
            String schema = c.getSchema();
            List<String> names = tableNames(md, catalog, schema);
            List<TableInfo> tables = new ArrayList<>(names.size());
            for (String name : names) {
                List<TableInfo.Column> columns = new ArrayList<>();
                try (ResultSet rs = md.getColumns(catalog, schema, name, "%")) {
                    while (rs.next()) {
                        if (!name.equals(rs.getString("TABLE_NAME"))) {
                            continue; // '_'는 LIKE 와일드카드라 다른 테이블이 섞일 수 있다.
                        }
                        String type = rs.getString("TYPE_NAME");
                        int size = rs.getInt("COLUMN_SIZE");
                        if (type != null && type.toUpperCase(Locale.ROOT).contains("CHAR") && size > 0) {
                            type = type + "(" + size + ")";
                        }
                        columns.add(new TableInfo.Column(rs.getString("COLUMN_NAME"), type));
                    }
                }
                tables.add(new TableInfo(name, columns));
            }
            return tables; // 커밋하지 않는다: 사용자의 커밋 안 된 변경을 건드리면 안 된다.
        } catch (SQLException e) {
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    @Override
    public synchronized long importRows(String table, List<CsvColumn> columns, Iterator<List<String>> rows) {
        Connection c = requireConnection();
        StringBuilder ddl = new StringBuilder("CREATE TABLE ").append(quote(table)).append(" (");
        StringBuilder insert = new StringBuilder("INSERT INTO ").append(quote(table)).append(" (");
        StringBuilder marks = new StringBuilder();
        for (int i = 0; i < columns.size(); i++) {
            CsvColumn col = columns.get(i);
            String sep = i == 0 ? "" : ", ";
            ddl.append(sep).append(quote(col.name())).append(' ').append(sqlType(col.type(), col.maxLength(), col.scale()));
            insert.append(sep).append(quote(col.name()));
            marks.append(i == 0 ? "?" : ", ?");
        }
        ddl.append(')');
        insert.append(") VALUES (").append(marks).append(')');

        boolean created = false;
        long count = 0;
        try {
            try (Statement st = c.createStatement()) {
                st.execute(ddl.toString());
            }
            created = true;
            try (PreparedStatement ps = c.prepareStatement(insert.toString())) {
                int pending = 0;
                while (rows.hasNext()) {
                    List<String> row = rows.next();
                    count++;
                    for (int i = 0; i < columns.size(); i++) {
                        bind(ps, i + 1, columns.get(i), row.get(i), count);
                    }
                    ps.addBatch();
                    if (++pending == BATCH_SIZE) {
                        ps.executeBatch();
                        pending = 0;
                    }
                }
                if (pending > 0) {
                    ps.executeBatch();
                }
            }
            c.commit();
            uncommitted = false;
            return count;
        } catch (SQLException | RuntimeException e) {
            undoImport(c, table, created);
            if (e instanceof SqlEngineException se) {
                throw se;
            }
            throw new SqlEngineException(e.getMessage(), e);
        }
    }

    /** CSV 타입을 이 엔진의 컬럼 타입으로. 기본은 H2·오라클 문법. */
    public String sqlType(ColumnType type, int maxLength, int scale) {
        return switch (type) {
            case INTEGER -> "NUMBER(19)";
            case DECIMAL -> "NUMBER";
            case DATE -> "DATE";
            case TIMESTAMP -> "TIMESTAMP";
            case TEXT -> {
                int n = textLength(maxLength);
                yield n > 4000 ? "CLOB" : textType(n);
            }
        };
    }

    /** 문자 컬럼 타입. 오라클은 바이트가 아닌 글자 수로 센다. */
    protected String textType(int length) {
        return "VARCHAR2(" + length + ")";
    }

    static int textLength(int maxLength) {
        int n = Math.max(10, maxLength);
        return (n + 9) / 10 * 10;
    }

    private static final int BATCH_SIZE = 1000;

    /** 따옴표로 감싼 이름. 이름은 대문자로 넘어오므로 따옴표 없이 써도 같은 테이블·컬럼을 가리킨다. */
    public static String quote(String name) {
        return '"' + name.replace("\"", "\"\"") + '"';
    }

    private static void bind(PreparedStatement ps, int index, CsvColumn col, String raw, long rowNumber)
            throws SQLException {
        Object v;
        try {
            v = ValueConverter.convert(raw, col.type());
        } catch (IllegalArgumentException e) {
            String label = col.type().label();
            throw new SqlEngineException("%d행 %s 열의 값 '%s'를 %s%s 바꿀 수 없습니다"
                    .formatted(rowNumber, col.name(), raw, label, particle(label)));
        }
        if (v == null) {
            ps.setNull(index, switch (col.type()) {
                case INTEGER -> Types.BIGINT;
                case DECIMAL -> Types.DECIMAL;
                case DATE -> Types.DATE;
                case TIMESTAMP -> Types.TIMESTAMP;
                case TEXT -> Types.VARCHAR;
            });
        } else if (v instanceof Long l) {
            ps.setLong(index, l);
        } else if (v instanceof BigDecimal d) {
            ps.setBigDecimal(index, d);
        } else if (v instanceof LocalDate d) {
            ps.setDate(index, java.sql.Date.valueOf(d));
        } else if (v instanceof LocalDateTime t) {
            ps.setTimestamp(index, Timestamp.valueOf(t));
        } else {
            ps.setString(index, v.toString());
        }
    }

    /** '로'/'으로': 받침이 있으면(ㄹ 제외) '으로'. */
    private static String particle(String word) {
        char last = word.charAt(word.length() - 1);
        if (last < 0xAC00 || last > 0xD7A3) {
            return "로";
        }
        int jong = (last - 0xAC00) % 28;
        return jong == 0 || jong == 8 ? "로" : "으로";
    }

    private static void undoImport(Connection c, String table, boolean created) {
        try {
            c.rollback();
            if (created) {
                try (Statement st = c.createStatement()) {
                    st.execute("DROP TABLE " + quote(table));
                }
                c.commit();
            }
        } catch (SQLException ignored) {
            // 원래 오류를 보여 주는 것이 더 중요하다.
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

    // ── 되돌리며 미리보기 ─────────────────────────────────────────────
    @Override
    public synchronized Rehearsal rehearse(String sql, List<String> tables, int cap) {
        Connection c = requireConnection();
        List<TableInfo> known = listTables();
        List<String> names = new ArrayList<>();
        for (String t : tables == null ? List.<String>of() : tables) {
            known.stream().filter(k -> k.name().equalsIgnoreCase(t)).findFirst().ifPresent(k -> {
                if (!names.contains(k.name())) {
                    names.add(k.name());
                }
            });
        }
        closePaged();
        boolean wasUncommitted = uncommitted;
        // 세이브포인트가 없으면(DuckDB) 트랜잭션 전체를 되돌린다. 그때는 커밋하지 않은 변경이 없어야 한다.
        java.sql.Savepoint sp = null;
        try {
            sp = c.setSavepoint("SQLP_REHEARSE");
        } catch (SQLException | UnsupportedOperationException e) {
            if (wasUncommitted) {
                throw new SqlEngineException("커밋하지 않은 변경이 있어 되돌리며 미리보기를 할 수 없습니다. "
                        + "이 DB는 세이브포인트가 없어 되돌릴 때 그 변경까지 지워지기 때문입니다. 커밋하거나 롤백한 뒤 다시 시도하세요", e);
            }
        }
        Map<String, Snapshot> before = new java.util.LinkedHashMap<>();
        QueryResult r;
        Map<String, Snapshot> after = new java.util.LinkedHashMap<>();
        try {
            for (String n : names) {
                before.put(n, snapshot(c, n, cap));
            }
            r = execute(stripTrailingSemicolon(sql), 0, 0);
            for (String n : names) {
                after.put(n, snapshot(c, n, cap));
            }
        } catch (SQLException e) {
            undo(c, sp);
            uncommitted = wasUncommitted;
            throw new SqlEngineException(e.getMessage(), e);
        } catch (RuntimeException e) {
            undo(c, sp);
            uncommitted = wasUncommitted;
            throw e;
        }
        List<String> output = quietOutput(c);
        undo(c, sp);
        uncommitted = wasUncommitted;
        List<Rehearsal.TableChange> changes = new ArrayList<>();
        for (String n : names) {
            changes.add(diff(n, before.get(n), after.get(n)));
        }
        return new Rehearsal(r.updateCount(), output, changes);
    }

    /**
     * 세이브포인트까지(없으면 트랜잭션 전체를) 되돌린다. 되돌리지 못하면 반드시 알린다(데이터가 바뀐 채로 남았을 수 있다).
     */
    private static void undo(Connection c, java.sql.Savepoint sp) {
        try {
            if (sp == null) {
                c.rollback();
            } else {
                c.rollback(sp);
            }
        } catch (SQLException e) {
            throw new SqlEngineException("실행한 뒤 되돌리지 못했습니다. 롤백 버튼으로 되돌리세요: " + e.getMessage(), e);
        }
    }

    private record Snapshot(List<String> columns, List<List<Object>> rows, long total, boolean exact) {
    }

    private static Snapshot snapshot(Connection c, String table, int cap) throws SQLException {
        long total;
        try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery("SELECT COUNT(*) FROM " + quote(table))) {
            rs.next();
            total = rs.getLong(1);
        }
        if (total > cap) {
            return new Snapshot(List.of(), List.of(), total, false);
        }
        try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery("SELECT * FROM " + quote(table))) {
            QueryResult r = readResult(rs, cap, System.nanoTime());
            return new Snapshot(r.columns(), r.rows(), total, true);
        }
    }

    private static Rehearsal.TableChange diff(String table, Snapshot before, Snapshot after) {
        int shown = 5;
        if (!before.exact() || !after.exact()) {
            return new Rehearsal.TableChange(table, List.of(), List.of(), List.of(), Math.max(0, after.total() - before.total()),
                    Math.max(0, before.total() - after.total()), before.total(), after.total(), false);
        }
        Map<List<Object>, Integer> left = new java.util.HashMap<>();
        for (List<Object> row : before.rows()) {
            left.merge(row, 1, Integer::sum);
        }
        List<List<Object>> added = new ArrayList<>();
        long addedCount = 0;
        for (List<Object> row : after.rows()) {
            Integer n = left.get(row);
            if (n != null && n > 0) {
                left.put(row, n - 1);
            } else {
                addedCount++;
                if (added.size() < shown) {
                    added.add(row);
                }
            }
        }
        List<List<Object>> removed = new ArrayList<>();
        long removedCount = 0;
        Map<List<Object>, Integer> rest = new java.util.HashMap<>(left);
        for (List<Object> row : before.rows()) {
            Integer n = rest.get(row);
            if (n != null && n > 0) {
                rest.put(row, n - 1);
                removedCount++;
                if (removed.size() < shown) {
                    removed.add(row);
                }
            }
        }
        List<String> columns = after.columns().isEmpty() ? before.columns() : after.columns();
        return new Rehearsal.TableChange(table, columns, added, removed, addedCount, removedCount, before.total(), after.total(), true);
    }

    // ── 큰 결과를 페이지로 나눠 읽기 ─────────────────────────────────────
    /** 뒤로 넘길 때 다시 실행하지 않도록 기억해 두는 페이지 수 */
    private static final int CACHED_PAGES = 20;

    private String pagedSql;

    private List<BindParam> pagedBinds = List.of();
    private int pagedSize;
    private Statement pagedStatement;
    private ResultSet pagedRows;
    private List<String> pagedColumns;
    /** 열어 둔 결과에서 지금까지 읽은 행 수 */
    private long pagedPosition;
    /** 결과 끝까지 읽었으면 전체 행 수, 아니면 null */
    private Long pagedEnd;
    private final java.util.LinkedHashMap<Integer, List<List<Object>>> pageCache = new java.util.LinkedHashMap<>(16, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(java.util.Map.Entry<Integer, List<List<Object>>> eldest) {
            return size() > CACHED_PAGES;
        }
    };

    @Override
    public synchronized PageRead readPage(String sql, int page, int pageSize) {
        return readPage(sql, page, pageSize, List.of());
    }

    @Override
    public synchronized PageRead readPage(String sql, int page, int pageSize, List<BindParam> params) {
        List<BindParam> binds = params == null ? List.of() : params;
        Connection c = requireConnection();
        if (page < 0 || pageSize <= 0) {
            throw new SqlEngineException("페이지 번호가 올바르지 않습니다");
        }
        String text = stripTrailingSemicolon(sql == null ? "" : sql);
        // 같은 글이라도 바인드 값이 다르면 다른 결과다
        if (!text.equals(pagedSql) || pageSize != pagedSize || !binds.equals(pagedBinds)) {
            closePaged();
            pageCache.clear();
            pagedSql = text;
            pagedBinds = binds;
            pagedSize = pageSize;
            pagedEnd = null;
        }
        List<List<Object>> cached = pageCache.get(page);
        if (cached != null && pagedColumns != null) {
            return new PageRead(pagedColumns, cached, hasMoreAfter(page, cached.size()));
        }
        try {
            return readFromCursor(c, text, page, pageSize, binds);
        } catch (SQLException first) {
            // 커밋 등으로 열어 둔 결과가 닫혔으면 한 번 다시 열어 읽는다.
            closePaged();
            try {
                return readFromCursor(c, text, page, pageSize, binds);
            } catch (SQLException e) {
                closePaged();
                boolean lost = false;
                if (abortsTransactionOnError() && transactionAborted(c)) {
                    try {
                        c.rollback();
                    } catch (SQLException ignored) {
                        // 롤백도 안 되면 다음 실행이 같은 오류를 보여 준다.
                    }
                    lost = uncommitted;
                    uncommitted = false;
                }
                throw new SqlEngineException(lost ? e.getMessage() + "\n" + CANCELLED_BY_ERROR : e.getMessage(), e);
            }
        }
    }

    private boolean hasMoreAfter(int page, int read) {
        if (read < pagedSize) {
            return false;
        }
        return pagedEnd == null || pagedEnd > (long) (page + 1) * pagedSize;
    }

    private PageRead readFromCursor(Connection c, String sql, int page, int pageSize, List<BindParam> binds) throws SQLException {
        long start = (long) page * pageSize;
        if (pagedRows == null || pagedPosition > start) {
            closePaged();
            pagedStatement = binds.isEmpty() ? c.createStatement() : c.prepareStatement(sql);
            if (!binds.isEmpty()) {
                bindParams((PreparedStatement) pagedStatement, binds);
            }
            try {
                pagedStatement.setFetchSize(pageSize);
            } catch (SQLException unsupported) {
                // 가져오는 크기를 정할 수 없는 드라이버는 기본값으로 읽는다.
            }
            if (!(binds.isEmpty() ? pagedStatement.execute(sql) : ((PreparedStatement) pagedStatement).execute())) {
                closePaged();
                throw new SqlEngineException("행을 돌려주는 조회만 페이지로 나눠 읽을 수 있습니다");
            }
            pagedRows = pagedStatement.getResultSet();
            ResultSetMetaData meta = pagedRows.getMetaData();
            List<String> columns = new ArrayList<>();
            for (int i = 1; i <= meta.getColumnCount(); i++) {
                columns.add(meta.getColumnLabel(i));
            }
            pagedColumns = List.copyOf(columns);
            pagedPosition = 0;
        }
        ResultSetMetaData meta = pagedRows.getMetaData();
        int n = meta.getColumnCount();
        while (pagedPosition < start) {
            if (!pagedRows.next()) {
                pagedEnd = pagedPosition;
                return new PageRead(pagedColumns, List.of(), false);
            }
            pagedPosition++;
        }
        List<List<Object>> rows = new ArrayList<>();
        while (rows.size() < pageSize) {
            if (!pagedRows.next()) {
                pagedEnd = pagedPosition;
                break;
            }
            Object[] row = new Object[n];
            for (int i = 1; i <= n; i++) {
                row[i - 1] = readValue(pagedRows, i, meta.getColumnType(i));
            }
            rows.add(Arrays.asList(row));
            pagedPosition++;
        }
        List<List<Object>> read = java.util.Collections.unmodifiableList(rows);
        pageCache.put(page, read);
        return new PageRead(pagedColumns, read, hasMoreAfter(page, read.size()));
    }

    private void closePaged() {
        try {
            if (pagedStatement != null) {
                pagedStatement.close();
            }
        } catch (SQLException ignored) {
            // 이미 닫혔으면 그대로 둔다.
        } finally {
            pagedStatement = null;
            pagedRows = null;
            pagedPosition = 0;
        }
    }

    protected Connection requireConnection() {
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

    /** BLOB은 앞쪽 이만큼만 16진수로 보여 주고 전체 바이트 수를 덧붙인다 */
    private static final int BLOB_SHOWN_BYTES = 2000;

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
            case Types.BINARY, Types.VARBINARY, Types.LONGVARBINARY -> {
                // 오라클이 RAW를 보여 주는 것처럼 16진수(대문자)로
                byte[] b = rs.getBytes(i);
                return b == null ? null : HexFormat.of().withUpperCase().formatHex(b);
            }
            case Types.BLOB -> {
                Blob blob;
                try {
                    blob = rs.getBlob(i);
                } catch (SQLFeatureNotSupportedException e) {
                    byte[] b = rs.getBytes(i);
                    return b == null ? null : HexFormat.of().withUpperCase().formatHex(b);
                }
                if (blob == null) {
                    return null;
                }
                long length = blob.length();
                byte[] head = blob.getBytes(1, (int) Math.min(length, BLOB_SHOWN_BYTES));
                String hex = HexFormat.of().withUpperCase().formatHex(head);
                return length > BLOB_SHOWN_BYTES ? hex + "…(" + length + "바이트)" : hex;
            }
            default -> {
                Object v = rs.getObject(i);
                // H2의 JSON처럼 글을 바이트로 돌려주는 타입은 DB가 내준 글로
                return v instanceof byte[] ? rs.getString(i) : toJsonValue(v);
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
        if (v instanceof java.math.BigInteger b) {
            // DuckDB의 SUM(정수)은 HUGEINT로 온다: 다른 정수처럼 숫자로(15자리를 넘으면 글자로)
            return b.abs().toString().length() <= 15 ? (Object) b.longValueExact() : b.toString();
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
