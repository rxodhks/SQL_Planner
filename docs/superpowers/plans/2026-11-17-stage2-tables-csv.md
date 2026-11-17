# 2단계: 테이블 목록과 CSV 불러오기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 왼쪽 패널에 현재 엔진의 테이블과 컬럼이 보이고, CSV를 끌어다 놓거나 골라서 미리보기에서 이름·타입을 고친 뒤 테이블로 가져올 수 있다.

**Architecture:** CSV는 서버가 받아 임시 파일로 두고 한 번 끝까지 읽어 인코딩·구분자·컬럼 타입·행 수를 정한다(미리보기). 사용자가 확정하면 현재 엔진에 CREATE TABLE 후 1,000행 단위 배치 INSERT, 커밋. 테이블 목록은 JDBC 메타데이터로 읽는다.

**Tech Stack:** 기존 + `org.apache.commons:commons-csv:1.12.0`

**Spec:** `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md` §7.1, §6

## Global Constraints
- 타입 5종: 정수 `INTEGER`, 소수 `DECIMAL`, 날짜 `DATE`, 날짜시간 `TIMESTAMP`, 문자 `TEXT`.
- 엔진별 DDL: H2 `NUMBER(19)`/`NUMBER`/`DATE`/`TIMESTAMP`/`VARCHAR2(n)`(n>4000이면 `CLOB`); 오라클은 문자만 `VARCHAR2(n CHAR)`; DuckDB `BIGINT`/`DECIMAL(38,s)`/`DATE`/`TIMESTAMP`/`VARCHAR`. n = max(10, 최대 길이)를 10 단위로 올림.
- 빈 값은 NULL. 첫 줄은 머리글.
- 인코딩: UTF-8(BOM 포함)로 읽히면 UTF-8, 아니면 MS949(엑셀 한글 CSV).
- 구분자: 첫 줄에서 `,` `\t` `;` `|` 중 가장 많은 것.
- 식별자: 영문·숫자·한글·`_`만 남기고 나머지는 `_`, 대문자, 30자 이하, 숫자로 시작하면 앞에 `C_`, 예약어면 뒤에 `_`, 중복이면 `_2`… 빈 머리글은 `COL_{n}`.
- 타입 추론은 전체 행 기준: 모두 정수(앞자리 0 없는, 18자리 이하) → 정수; 모두 숫자(천 단위 쉼표 허용) → 소수; 모두 `yyyy-MM-dd`·`yyyy/MM/dd`·`yyyy.MM.dd` → 날짜; 모두 그 날짜 + `[ T]HH:mm[:ss]` → 날짜시간; 그 외 문자. 값이 하나도 없으면 문자.
- 가져오기는 바로 커밋된다(화면에 안내). 실패하면 롤백하고 만든 테이블을 지운다.
- 업로드 파일은 `{dataDir}/uploads/`, 가져오기·취소 시 삭제, 서버 시작 시 남은 것 삭제. 최대 500MB.

## Review Focus
1. 엑셀에서 저장한 한글 CSV(MS949) → 글자 깨짐 없이 미리보기·가져오기 (Task 1, Task 6)
2. 우편번호·ID처럼 앞자리 0인 숫자 → 문자로 유지 (Task 1)
3. `date`, `order`, `number` 같은 머리글 → 예약어 충돌 없이 테이블 생성 (Task 1)
4. 같은 이름 테이블이 이미 있음 → DB 오류 메시지를 창에 보여 주고 창 유지 (Task 2, Task 5)
5. 사용자가 타입을 바꿔 변환이 안 되는 값이 있음 → "N행 COL 열의 값 'x'를 정수로 바꿀 수 없습니다", 테이블 남지 않음 (Task 2)

### Task 1: CSV 분석기 (`dev.sqlvisual.csv`)
**Files:** Create `csv/ColumnType.java`, `csv/CsvColumn.java`, `csv/CsvAnalysis.java`, `csv/CsvAnalyzer.java`, `csv/Identifiers.java`, `csv/ValueConverter.java`. Test `csv/CsvAnalyzerTest.java`, `csv/IdentifiersTest.java`, `csv/ValueConverterTest.java`.
**Produces:**
```java
public enum ColumnType { INTEGER, DECIMAL, DATE, TIMESTAMP, TEXT }
public record CsvColumn(String sourceName, String name, ColumnType type, int maxLength, int scale) {}
public record CsvAnalysis(Charset charset, char delimiter, List<CsvColumn> columns, List<List<String>> sample, long rowCount) {}
CsvAnalyzer.analyze(Path file, String fileName) -> CsvAnalysis   // sample = 첫 5행
CsvAnalyzer.rows(Path file, Charset cs, char delimiter) -> CloseableIterator<List<String>>  // 머리글 제외, 빈 값은 null
Identifiers.of(String raw, int index, Set<String> taken) -> String
Identifiers.tableName(String fileName) -> String
ValueConverter.convert(String raw, ColumnType type) -> Object   // 실패 시 IllegalArgumentException
```
### Task 2: 엔진의 테이블 목록과 가져오기
**Files:** Modify `SqlEngine`, `JdbcEngine`, `H2Engine`, `OracleEngine`, `DuckDbEngine`. Create `engine/TableInfo.java`. Test `engine/CatalogAndImportTest.java`(H2, DuckDB).
**Produces:**
```java
public record TableInfo(String name, List<Column> columns) { public record Column(String name, String type) {} }
List<TableInfo> SqlEngine.listTables();                       // 현재 스키마의 테이블, 이름순
long SqlEngine.importRows(String table, List<CsvColumn> cols, Iterator<List<String>> rows); // 커밋, 실패 시 롤백+DROP, SqlEngineException
String JdbcEngine.sqlType(ColumnType t, int maxLength, int scale)  // 엔진별
```
### Task 3: API
**Files:** Create `api/TableController.java`, `api/ImportController.java`, `api/ImportService.java`; Modify `ApiTest`, `application.properties`(multipart 500MB). Test `api/ImportApiTest.java`.
- `GET /api/tables` → `[{name, columns:[{name,type}]}]`
- `POST /api/import/preview` (multipart `file`) → `{id, fileName, tableName, encoding, delimiter, rowCount, columns:[{sourceName,name,type,maxLength,scale}], sample}`
- `POST /api/import/{id}` `{tableName, columns:[{name,type}]}` → `{tableName, rowCount}`; 없는 id → 400 "가져올 파일이 없습니다. 다시 선택하세요"
- `DELETE /api/import/{id}` → `{ok:true}`
### Task 4: 화면 — 테이블 목록
**Files:** Create `components/TableList.tsx`(+css, test); Modify `api.ts`, `App.tsx`.
- 테이블 이름 목록, 클릭하면 컬럼(이름 · 타입) 펼침. 비었으면 "테이블이 없습니다. CSV를 끌어다 놓거나 CREATE TABLE로 만드세요".
- 엔진 연결·변경 후, SELECT가 아닌 문장 실행 성공 후, 가져오기 후 목록 갱신.
### Task 5: 화면 — CSV 가져오기 창
**Files:** Create `components/ImportDialog.tsx`(+css, test); Modify `App.tsx`, `TableList.tsx`(+ 버튼 = 파일 선택).
- 창 끌어다 놓기(.csv/.tsv/.txt) 또는 + 버튼. 미리보기: 테이블 이름 입력, 컬럼별 원래 이름 · 이름 입력 · 타입 선택(정수/소수/날짜/날짜시간/문자), 첫 5행, `UTF-8 · 쉼표 구분 · 1,234행`, 안내 "가져오면 바로 저장(커밋)됩니다". 가져오기 중 "가져오는 중…". 실패 시 메시지, 창 유지. 성공 시 상태 표시줄 "ORDERS 테이블을 만들고 1,234행을 넣었습니다".
### Task 6: E2E
- H2에서 MS949 한글 CSV(머리글에 `date`, 앞자리 0 ID 포함) 가져오기 → 목록·컬럼·SELECT 확인. DuckDB에서 UTF-8 CSV 가져오기.
