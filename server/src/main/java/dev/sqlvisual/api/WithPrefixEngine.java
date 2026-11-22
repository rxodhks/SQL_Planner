package dev.sqlvisual.api;

import dev.sqlvisual.engine.ConnectionInfo;
import dev.sqlvisual.csv.CsvColumn;
import dev.sqlvisual.engine.EngineKind;
import dev.sqlvisual.engine.QueryResult;
import dev.sqlvisual.engine.Relation;
import dev.sqlvisual.engine.SqlEngine;
import dev.sqlvisual.engine.SqlEngineException;
import dev.sqlvisual.engine.TableInfo;

import java.util.Iterator;
import java.util.List;
import java.util.regex.Pattern;

/**
 * 사용자가 쓴 WITH 절을 모든 조회 앞에 붙여 실행하는 엔진.
 * WITH로 정의한 이름을 인라인 뷰·조인·GROUP BY 어디서 불러도 DB가 같은 정의로 읽는다.
 * 맨 앞의 WITH는 H2, DuckDB, 오라클 모두 받는다.
 */
final class WithPrefixEngine implements SqlEngine {

    private static final Pattern STARTS_WITH = Pattern.compile("^\\s*WITH\\b", Pattern.CASE_INSENSITIVE);

    private final SqlEngine inner;
    private final String prefix;

    private WithPrefixEngine(SqlEngine inner, String prefix) {
        this.inner = inner;
        this.prefix = prefix;
    }

    /** with가 비어 있으면 그대로, 아니면 검사한 뒤 그 절을 붙이는 엔진 */
    static SqlEngine of(SqlEngine engine, String with) {
        if (with == null || with.isBlank()) {
            return engine;
        }
        WhereGuard.check(with);
        if (!STARTS_WITH.matcher(WhereGuard.codeOnly(with)).find()) {
            throw new SqlEngineException("WITH 절은 WITH로 시작해야 합니다");
        }
        return new WithPrefixEngine(engine, with + "\n");
    }

    @Override
    public QueryResult execute(String sql, int maxRows) {
        return inner.execute(prefix + sql, maxRows);
    }

    @Override
    public QueryResult execute(String sql, int maxRows, int timeoutSeconds) {
        return inner.execute(prefix + sql, maxRows, timeoutSeconds);
    }

    @Override
    public EngineKind kind() {
        return inner.kind();
    }

    @Override
    public void connect(ConnectionInfo info) {
        inner.connect(info);
    }

    @Override
    public void disconnect() {
        inner.disconnect();
    }

    @Override
    public boolean isConnected() {
        return inner.isConnected();
    }

    @Override
    public void commit() {
        inner.commit();
    }

    @Override
    public void rollback() {
        inner.rollback();
    }

    @Override
    public List<Relation> declaredRelations() {
        return inner.declaredRelations();
    }

    @Override
    public List<TableInfo> listTables() {
        return inner.listTables();
    }

    @Override
    public long importRows(String table, List<CsvColumn> columns, Iterator<List<String>> rows) {
        throw new SqlEngineException("WITH 미리보기 중에는 가져오기를 하지 않습니다");
    }

    @Override
    public String firstRows(String quotedTable, int n) {
        return inner.firstRows(quotedTable, n);
    }

    @Override
    public String sliceRows(String quotedTable, long offset, int n) {
        return inner.sliceRows(quotedTable, offset, n);
    }

    @Override
    public String oneRow() {
        return inner.oneRow();
    }
}
