package dev.sqlvisual.engine;

import dev.sqlvisual.csv.CsvColumn;

import java.util.Iterator;
import java.util.List;

/** 데이터베이스 엔진 하나. 오라클 외 엔진은 이 인터페이스를 구현해 추가한다. */
public interface SqlEngine {

    EngineKind kind();

    /** 접속한다. 실패하면 SqlEngineException. */
    void connect(ConnectionInfo info);

    /** 접속을 끊는다. 접속이 없어도 예외를 던지지 않는다. */
    void disconnect();

    boolean isConnected();

    QueryResult execute(String sql, int maxRows);

    /** 시간 제한(초)을 둔 실행. 0이면 제한 없음. */
    QueryResult execute(String sql, int maxRows, int timeoutSeconds);

    /** 사용자가 실행한 문장을 바인드 값과 함께(?자리에 순서대로). 바인드가 없으면 execute(sql, maxRows)와 같다. */
    default QueryResult execute(String sql, int maxRows, java.util.List<BindParam> params) {
        if (params == null || params.isEmpty()) {
            return execute(sql, maxRows);
        }
        throw new SqlEngineException("이 엔진은 바인드 변수를 지원하지 않습니다");
    }

    /** executeOwn을 바인드 값과 함께 */
    default QueryResult executeOwn(String sql, int maxRows, int timeoutSeconds, java.util.List<BindParam> params) {
        if (params == null || params.isEmpty()) {
            return executeOwn(sql, maxRows, timeoutSeconds);
        }
        throw new SqlEngineException("이 엔진은 바인드 변수를 지원하지 않습니다");
    }

    /** readPage를 바인드 값과 함께 */
    default PageRead readPage(String sql, int page, int pageSize, java.util.List<BindParam> params) {
        if (params == null || params.isEmpty()) {
            return readPage(sql, page, pageSize);
        }
        throw new SqlEngineException("이 엔진은 바인드 변수를 지원하지 않습니다");
    }

    /**
     * 사용자가 실행한 조회에 딸린 계산(예: 결과의 전체 행 수)을 시간 제한을 두고 실행한다.
     * 자동 계산과 달리 늘 사용자와 같은 연결·트랜잭션에서 실행해, 사용자가 본 결과와 맞는다.
     */
    default QueryResult executeOwn(String sql, int maxRows, int timeoutSeconds) {
        return execute(sql, maxRows, timeoutSeconds);
    }

    /**
     * 읽기만 하는 조회의 page번째(0부터) 페이지. 같은 sql을 이어 읽으면 열어 둔 결과에서 계속 읽는다.
     * 지원하지 않는 엔진은 SqlEngineException.
     */
    default PageRead readPage(String sql, int page, int pageSize) {
        throw new SqlEngineException("이 엔진은 결과를 페이지로 나눠 읽을 수 없습니다");
    }

    /**
     * 세이브포인트를 두고 sql을 실제로 실행한 뒤 그 세이브포인트까지 되돌린다. 실행 전에 하던(커밋하지 않은) 변경은 남는다.
     * tables는 바뀐 행을 비교할 테이블, cap은 행을 비교할 최대 행 수(넘으면 행 수만 비교).
     */
    default Rehearsal rehearse(String sql, List<String> tables, int cap) {
        throw new SqlEngineException("이 엔진은 되돌리며 미리보기를 할 수 없습니다");
    }

    void commit();

    void rollback();

    /** DB에 정의된 외래 키. 지원하지 않는 엔진은 빈 목록. */
    List<Relation> declaredRelations();

    /** 현재 스키마의 테이블과 컬럼, 이름순. */
    List<TableInfo> listTables();

    /**
     * 테이블을 만들고 행을 넣은 뒤 커밋한다. 넣은 행 수를 돌려준다.
     * 실패하면 롤백하고 만든 테이블을 지운 뒤 SqlEngineException.
     */
    long importRows(String table, List<CsvColumn> columns, Iterator<List<String>> rows);

    /**
     * 테이블의 앞쪽 n행만 담은 서브쿼리(괄호 포함). 대표 행을 고를 때 비교 범위를 줄인다.
     * H2(오라클 모드)와 오라클은 ROWNUM을 쓴다.
     */
    default String firstRows(String quotedTable, int n) {
        return "(SELECT * FROM " + quotedTable + " WHERE ROWNUM <= " + n + ")";
    }

    /** 테이블의 offset행 뒤 n행(데이터를 나눠 계산할 때 한 구간). */
    default String sliceRows(String quotedTable, long offset, int n) {
        return "(SELECT * FROM " + quotedTable + " OFFSET " + offset + " ROWS FETCH NEXT " + n + " ROWS ONLY)";
    }

    /** 한 행짜리 테이블. 오라클·H2는 DUAL. */
    default String oneRow() {
        return "DUAL";
    }

    /** 테이블의 기본 키·UNIQUE·NOT NULL·기본값·값의 종류. 알 수 없으면 null. */
    /**
     * 화면이 스스로 하는 계산(변화 칸)이 지금 커밋된 데이터만 보는지.
     * 오류로 트랜잭션이 취소되는 DB(DuckDB)는 커밋하지 않은 변경이 있는 동안 따로 연 연결에서 계산하므로 true.
     */
    /** 실제 실행 계획을 얻으려 문장을 실행할 때의 시간 제한(초) */
    int EXPLAIN_TIMEOUT_SECONDS = 120;

    /**
     * 문장을 실제로 실행해 DB가 쓴 실행 계획(실제 행 수 등)을 돌려준다. 한 문장(조회·INSERT·UPDATE·DELETE·MERGE)만 받는다.
     * changesData면 실행한 뒤 되돌린다(그 전의 커밋하지 않은 변경은 남긴다).
     */
    default Plan explain(String sql, boolean changesData) {
        throw new SqlEngineException("이 DB는 실행 계획을 보여 줄 수 없습니다");
    }

    default boolean samplesSeeCommittedOnly() {
        return false;
    }

    default TableRules rules(String table) {
        return null;
    }

    /**
     * 실행하지 않고 DB가 문장을 해석만 해 본다(문법·이름·이 DB가 지원하는 문장인지). 틀리면 SqlEngineException.
     * INSERT·UPDATE·DELETE·MERGE에만 쓴다(구조를 바꾸는 문장은 해석만 해도 실행되는 DB가 있다).
     */
    default void parseOnly(String sql) {
    }
}
