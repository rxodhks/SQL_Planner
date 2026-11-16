# 1단계: 오라클 연결과 쿼리 실행 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 화면에서 오라클에 접속하고, SQL을 입력해 실행하면 결과 표가 나오는, 실행 가능한 첫 버전을 만든다.

**Architecture:** React(Vite) 화면이 `/api`로 Java Spring Boot 서버를 호출하고, 서버는 `SqlEngine` 인터페이스 뒤의 `OracleEngine`으로 JDBC 연결 하나를 유지한다. JDBC 공통 동작은 `JdbcEngine`에 두어 H2(오라클 호환 모드)로 자동 테스트하고, 실제 오라클은 사용자 PC에서 확인한다.

**Tech Stack:** Java 21, Spring Boot 3.5.x, Gradle 8.14 (Kotlin DSL), ojdbc11, H2(테스트), JUnit 5 · React 19, Vite, TypeScript, CodeMirror 6(`@uiw/react-codemirror`, `@codemirror/lang-sql`), Vitest + Testing Library

**Spec:** `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md`

## Global Constraints

- 서버 `localhost:8080`, 화면 `localhost:5173`. Vite가 `/api`를 8080으로 프록시한다.
- 자동 커밋 끔. 커밋/롤백은 화면 버튼으로만.
- DB 비밀번호는 파일·로그·응답에 남기지 않는다 (메모리에만).
- 결과는 한 번에 최대 1,000행. 더 있으면 `truncated: true`.
- 오류는 DB 메시지(ORA-xxxxx)를 그대로 화면에 보여 준다.
- 화면 색: 바탕 `#15161A`, 사이드·결과·헤더 `#1A1B20`, 입력창 `#1E2026`, 글자 `#DFE1E5`, 보조 글자 `#9AA0AC`, 강조 `#8AB4FF`, 테이블 선 `#30343E`(1px), NULL `#F2A65A`. 패널 사이 외곽선 없음, 테이블에만 얇은 선.
- 글꼴: Inter(화면), JetBrains Mono(SQL·데이터). 버튼 터치 영역 44px 이상.
- 화면 문구는 한국어.
- 1단계 범위 밖: 테이블 목록, CSV, 관계도, 실시간 변화 캔버스, 위험 쿼리 확인 창. 해당 자리는 빈 패널로 둔다.

## Review Focus

1. **연결 전에 실행**: 접속하지 않고 실행을 누르면 서버가 죽지 않고 "먼저 데이터베이스에 연결하세요"가 나온다. → Task 3
2. **끝의 세미콜론**: `SELECT 1 FROM dual;`처럼 `;`로 끝나도 실행된다 (JDBC는 `;`에서 ORA-00933). → Task 2
3. **NULL과 빈 문자열 구분**: NULL 값은 `null`로 전달되어 화면에 주황색 `NULL`로, 빈 문자열과 다르게 보인다. → Task 2, Task 6
4. **SELECT가 아닌 문장**: `UPDATE`/`CREATE` 실행 시 표 대신 "n행이 변경되었습니다"가 나온다. → Task 2, Task 6
5. **날짜·큰 숫자·CLOB 컬럼**: JSON으로 바꿀 수 없는 타입 때문에 500 오류가 나지 않고 문자열로 표시된다. → Task 2

## File Structure

```
sql-visual-tool/
  docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md
  server/
    build.gradle.kts, settings.gradle.kts
    src/main/java/dev/sqlvisual/
      SqlVisualApplication.java
      engine/SqlEngine.java          인터페이스
      engine/ConnectionInfo.java     record
      engine/QueryResult.java        record
      engine/SqlEngineException.java
      engine/JdbcEngine.java         JDBC 공통 구현
      engine/OracleEngine.java       오라클 URL 조립
      api/SessionController.java     연결·해제·상태·커밋·롤백
      api/QueryController.java       실행
      api/ApiExceptionHandler.java   오류 → JSON
    src/test/java/dev/sqlvisual/...
  web/
    package.json, vite.config.ts, index.html
    src/main.tsx, App.tsx, theme.css
    src/api.ts                       서버 호출
    src/components/ConnectionDialog.tsx
    src/components/SqlEditor.tsx
    src/components/ResultGrid.tsx
    src/components/*.test.tsx
  README.md                          PC에서 실행하는 방법
```

---

### Task 1: 서버 뼈대와 엔진 타입

**Files:**
- Create: `server/settings.gradle.kts`, `server/build.gradle.kts`, `SqlVisualApplication.java`, `engine/SqlEngine.java`, `engine/ConnectionInfo.java`, `engine/QueryResult.java`, `engine/SqlEngineException.java`
- Test: `server/src/test/java/dev/sqlvisual/SqlVisualApplicationTests.java`

**Interfaces:**
- Produces:
```java
public record ConnectionInfo(String host, int port, String serviceName, String username, String password) {}
// toString()은 password를 "***"로 가린다.

public record QueryResult(List<String> columns, List<List<Object>> rows,
                          boolean truncated, Integer updateCount, long elapsedMs) {}
// SELECT: columns/rows 채움, updateCount = null.  그 외: columns/rows 빈 리스트, updateCount = 변경 행 수.

public interface SqlEngine {
    void connect(ConnectionInfo info);      // 실패 시 SqlEngineException
    void disconnect();                      // 연결이 없어도 예외 없음
    boolean isConnected();
    QueryResult execute(String sql, int maxRows);
    void commit();
    void rollback();
}
public class SqlEngineException extends RuntimeException { /* (String message), (String message, Throwable cause) */ }
```

- [ ] **Step 1:** Gradle 프로젝트 생성. 의존성: `spring-boot-starter-web`, `com.oracle.database.jdbc:ojdbc11`(runtime), 테스트에 `spring-boot-starter-test`, `com.h2database:h2`. Java toolchain 21. Gradle wrapper 포함.
- [ ] **Step 2:** 실패하는 테스트 작성: `contextLoads()` (`@SpringBootTest`), `connectionInfoToStringHidesPassword()` — `new ConnectionInfo("h",1521,"s","u","secret").toString()`에 `"secret"`이 없다.
- [ ] **Step 3:** Run `./gradlew test` → FAIL (클래스 없음).
- [ ] **Step 4:** 위 Interfaces의 타입과 `SqlVisualApplication` 작성.
- [ ] **Step 5:** Run `./gradlew test` → PASS.
- [ ] **Step 6:** Commit `feat(server): scaffold Spring Boot project and engine types`

### Task 2: JdbcEngine과 OracleEngine

**Files:**
- Create: `engine/JdbcEngine.java`, `engine/OracleEngine.java`
- Test: `engine/JdbcEngineTest.java`, `engine/OracleEngineTest.java`

**Interfaces:**
- Consumes: Task 1의 타입.
- Produces:
```java
public abstract class JdbcEngine implements SqlEngine {
    protected abstract String jdbcUrl(ConnectionInfo info);
    // connect: DriverManager.getConnection(jdbcUrl, username, password), setAutoCommit(false)
}
@Component
public class OracleEngine extends JdbcEngine {
    // jdbcUrl → "jdbc:oracle:thin:@//{host}:{port}/{serviceName}"
}
```

- [ ] **Step 1:** `JdbcEngineTest` 작성. 테스트용 하위 클래스가 `jdbc:h2:mem:t{임의};MODE=Oracle`을 돌려준다. 테스트:
  - `selectReturnsColumnsAndRows`: `CREATE TABLE t(id NUMBER, name VARCHAR2(20))`, 2행 삽입 후 `SELECT id, name FROM t ORDER BY id` → columns `["ID","NAME"]`, rows 2개, `updateCount == null`, `truncated == false`.
  - `nullStaysNullAndEmptyStringStaysEmpty`: name이 NULL인 행 → 해당 칸이 `null`.
  - `trailingSemicolonIsStripped`: `"SELECT 1 FROM dual; \n"` 실행 성공.
  - `maxRowsTruncates`: 5행 중 `maxRows=3` → rows 3개, `truncated == true`.
  - `updateReturnsCount`: `UPDATE t SET name='x'` → `updateCount == 2`, columns 빈 리스트.
  - `rollbackUndoesAndCommitKeeps`: INSERT 후 rollback → 0행; INSERT 후 commit, rollback → 1행.
  - `dateAndBigNumberBecomeStrings`: `DATE`, `TIMESTAMP`, `NUMBER(30)`, `CLOB` 컬럼 값이 모두 `String`으로 나온다 (날짜는 ISO 형식 `2026-11-16T09:00:00`, 숫자는 `BigDecimal.toPlainString()`).
  - `executeWithoutConnectionThrows`: `SqlEngineException`, 메시지 `"먼저 데이터베이스에 연결하세요"`.
  - `sqlErrorKeepsDatabaseMessage`: `SELECT * FROM no_such` → `SqlEngineException`, 메시지가 원래 `SQLException.getMessage()`와 같다.
  - `emptySqlThrows`: `"  ;"` → `SqlEngineException("실행할 SQL이 없습니다")`.
- [ ] **Step 2:** `OracleEngineTest.buildsThinUrl`: `("localhost",1521,"XE",…)` → `"jdbc:oracle:thin:@//localhost:1521/XE"`.
- [ ] **Step 3:** Run `./gradlew test` → FAIL.
- [ ] **Step 4:** 구현. 값 변환 규칙: `null`→`null`; `Integer/Long/Short/Byte/Double/Float/Boolean`→그대로; `BigDecimal`→소수 자릿수 0이고 15자리 이하면 `Long`, 아니면 `toPlainString()`; 날짜·시간 타입→ISO 문자열; `Clob`→문자열; 그 외→`toString()`. 세미콜론 제거는 끝의 공백과 `;`만 (단, `END;`로 끝나는 PL/SQL 블록은 건드리지 않는다). `Statement.execute(sql)`의 반환값으로 SELECT 여부 판단. `maxRows+1`행까지 읽어 `truncated` 결정. 모든 메서드 `synchronized`.
- [ ] **Step 5:** Run `./gradlew test` → PASS.
- [ ] **Step 6:** Commit `feat(server): JDBC engine with Oracle URL, value mapping and transactions`

### Task 3: REST API

**Files:**
- Create: `api/SessionController.java`, `api/QueryController.java`, `api/ApiExceptionHandler.java`
- Test: `api/ApiTest.java` (`@WebMvcTest`, `SqlEngine`은 `@MockitoBean`)

**Interfaces:**
- Consumes: `SqlEngine` 빈.
- Produces (모두 JSON):

| 메서드·경로 | 요청 | 성공 응답 |
|---|---|---|
| `POST /api/session/connect` | `{host, port, serviceName, username, password}` | `200 {"connected":true,"engine":"ORACLE","label":"{username}@{host}:{port}/{serviceName}"}` |
| `POST /api/session/disconnect` | 없음 | `200 {"connected":false}` |
| `GET /api/session` | 없음 | 연결 시 connect와 같은 모양, 아니면 `{"connected":false}` |
| `POST /api/session/commit` · `/rollback` | 없음 | `200 {"ok":true}` |
| `POST /api/query` | `{"sql":"…"}` | `200` `QueryResult` 그대로 (maxRows = 1000) |

  오류: `SqlEngineException` → `400 {"error":"<메시지>"}`. 그 외 예외 → `500 {"error":"서버 오류가 발생했습니다"}`.

- [ ] **Step 1:** `ApiTest` 작성: 위 표의 각 줄에 대해 상태 코드와 JSON 필드 확인; `connect` 응답과 `GET /api/session` 응답에 `password` 키가 없다; 엔진이 `SqlEngineException("ORA-00942: table or view does not exist")`를 던지면 `400`과 같은 메시지; 엔진이 `"먼저 데이터베이스에 연결하세요"`를 던지면 `400`과 그 메시지; `sql` 필드가 없으면 `400 {"error":"실행할 SQL이 없습니다"}`.
- [ ] **Step 2:** Run `./gradlew test` → FAIL.
- [ ] **Step 3:** 컨트롤러와 예외 처리기 구현. `label`은 컨트롤러가 메모리에 보관하고 disconnect 때 지운다.
- [ ] **Step 4:** Run `./gradlew test` → PASS.
- [ ] **Step 5:** Commit `feat(server): session and query REST API`

### Task 4: 화면 뼈대와 서버 호출

**Files:**
- Create: `web/` Vite React-TS 프로젝트, `vite.config.ts`(프록시 `/api` → `http://localhost:8080`, Vitest jsdom 설정), `src/theme.css`, `src/api.ts`, `src/App.tsx`
- Test: `src/api.test.ts`, `src/App.test.tsx`

**Interfaces:**
- Produces:
```ts
export type ConnectionInfo = { host: string; port: number; serviceName: string; username: string; password: string };
export type SessionState = { connected: boolean; engine?: string; label?: string };
export type QueryResult = { columns: string[]; rows: (string | number | boolean | null)[][];
                            truncated: boolean; updateCount: number | null; elapsedMs: number };
export async function connect(info: ConnectionInfo): Promise<SessionState>;
export async function disconnect(): Promise<SessionState>;
export async function getSession(): Promise<SessionState>;
export async function commit(): Promise<void>;
export async function rollback(): Promise<void>;
export async function runQuery(sql: string): Promise<QueryResult>;
// 응답이 2xx가 아니면 본문의 error 문자열을 message로 가진 Error를 던진다.
// 네트워크 실패면 Error("서버에 연결할 수 없습니다. 서버가 실행 중인지 확인하세요").
```
- 화면 배치(디자인 캔버스 "메인 화면" 기준): 헤더 56px / 본문(스트라이프 56px · 테이블 목록 232px · 가운데 · 관계도 264px) / 상태 표시줄 30px. 가운데는 위에서부터 SQL 입력(190px), 변화(남는 높이), 결과(196px). 1단계에서 테이블 목록·변화·관계도는 제목과 안내 문구 `이후 단계에서 추가됩니다`만 있는 빈 패널.

- [ ] **Step 1:** 프로젝트 생성, 의존성 설치 (`@uiw/react-codemirror`, `@codemirror/lang-sql`, `vitest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`).
- [ ] **Step 2:** 실패하는 테스트: `api.test.ts` — `fetch`를 모의해 `runQuery`가 `POST /api/query`에 `{sql}`을 보내는지, 400 응답의 `error`가 `Error.message`가 되는지, `fetch` 거부 시 위 네트워크 문구가 나오는지. `App.test.tsx` — `SQL 입력`, `변화`, `결과`, `테이블`, `관계도` 영역(aria-label)이 렌더링되는지.
- [ ] **Step 3:** Run `npm test -- --run` → FAIL.
- [ ] **Step 4:** `theme.css`(Global Constraints의 색·글꼴을 CSS 변수로), `api.ts`, `App.tsx` 뼈대 구현.
- [ ] **Step 5:** Run `npm test -- --run` → PASS. Run `npm run build` → 성공.
- [ ] **Step 6:** Commit `feat(web): app shell, theme and API client`

### Task 5: 연결 창과 헤더

**Files:**
- Create: `src/components/ConnectionDialog.tsx`
- Modify: `src/App.tsx`
- Test: `src/components/ConnectionDialog.test.tsx`, `src/App.test.tsx`

**Interfaces:**
- Consumes: `connect`, `disconnect`, `getSession`, `commit`, `rollback`.
- Produces: `<ConnectionDialog open onClose onConnected={(s: SessionState) => void} />`. 입력: 호스트(기본 `localhost`), 포트(기본 `1521`), 서비스 이름(기본 `XE`), 사용자 이름, 비밀번호(`type="password"`). 버튼 `연결`, `취소`.

- [ ] **Step 1:** 실패하는 테스트:
  - 기본값이 채워져 있다.
  - 사용자 이름이 비어 있으면 `연결` 버튼이 비활성.
  - `연결` 클릭 → `connect`가 입력값으로 호출되고, 성공하면 `onConnected` 호출 후 비밀번호 입력이 비워진다.
  - `connect`가 `Error("ORA-01017: invalid username/password; logon denied")`를 던지면 그 문구가 `role="alert"`로 보이고 창은 닫히지 않는다.
  - 연결 중에는 버튼 문구가 `연결 중…`이고 비활성.
  - App: 시작 시 `getSession`이 `{connected:false}`면 헤더에 `연결 안 됨`과 `연결` 버튼; 연결 후 초록 점, `ORACLE`, label이 보이고 `커밋`·`롤백` 버튼이 활성; 연결 전에는 `실행`·`커밋`·`롤백` 비활성.
- [ ] **Step 2:** Run → FAIL. **Step 3:** 구현 (네이티브 `<dialog>`, `<label>`+`<input>`). **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(web): connection dialog and header session state`

### Task 6: SQL 입력창과 결과 표

**Files:**
- Create: `src/components/SqlEditor.tsx`, `src/components/ResultGrid.tsx`
- Modify: `src/App.tsx`
- Test: `src/components/ResultGrid.test.tsx`, `src/components/SqlEditor.test.tsx`, `src/App.test.tsx`

**Interfaces:**
- Consumes: `runQuery`, `QueryResult`.
- Produces:
  - `<SqlEditor value onChange onRun={(sql: string) => void} />` — CodeMirror 6, `sql({ dialect: PLSQL, upperCaseKeywords: true })`, 줄 번호, `Mod-Enter`로 `onRun`. 선택 영역이 있으면 선택한 글자만, 없으면 전체를 넘긴다. 이 판단은 순수 함수 `sqlToRun(doc: string, from: number, to: number): string`으로 분리.
  - `<ResultGrid state />` — `state: {kind:'idle'} | {kind:'running'} | {kind:'error', message} | {kind:'done', result}`.

- [ ] **Step 1:** 실패하는 테스트:
  - `sqlToRun("a b", 0, 0) === "a b"`, `sqlToRun("SELECT 1; SELECT 2", 10, 18) === "SELECT 2"`.
  - ResultGrid `idle`: `쿼리를 실행하면 결과가 여기에 표시됩니다`.
  - `running`: `실행 중…`.
  - `error`: 메시지가 `role="alert"`로 그대로 보인다.
  - `done` SELECT: `<table>`에 컬럼 머리글과 행 번호(1부터)가 있고, `null` 칸은 글자 `NULL`(클래스 `null`)로, 빈 문자열 칸은 빈 칸으로 표시된다. 요약 `3행 · 0.04초` (`elapsedMs` 40 기준, 소수 둘째 자리).
  - `done` + `truncated`: `처음 1,000행만 표시합니다`.
  - `done` + `updateCount: 2`: 표 없이 `2행이 변경되었습니다`. `updateCount: 0`이고 컬럼이 없으면 `실행되었습니다`.
  - `done` SELECT 0행: 머리글은 보이고 `결과가 없습니다`.
  - App: 연결된 상태에서 `실행` 클릭 → `runQuery`가 입력창 내용으로 호출되고 결과가 표시된다; 실행 중에는 `실행` 버튼 비활성; 실패 시 오류 메시지 표시 후 다시 실행 가능.
- [ ] **Step 2:** Run → FAIL. **Step 3:** 구현. 표는 테이블에만 1px `#30343E` 선, 머리글 고정(sticky), 결과 영역 안에서 가로·세로 스크롤. **Step 4:** Run → PASS, `npm run build` 성공.
- [ ] **Step 5:** Commit `feat(web): SQL editor with PL/SQL dialect and result grid`

### Task 7: 실행 방법 문서와 전체 확인

**Files:**
- Create: `README.md`

- [ ] **Step 1:** README 작성 (한국어): 필요한 것(JDK 21, Node.js 22 이상, 실행 중인 오라클), 서버 실행 `cd server && gradlew.bat bootRun`, 화면 실행 `cd web && npm install && npm run dev`, 브라우저에서 `http://localhost:5173`, 접속 정보 입력 예(호스트 `localhost`, 포트 `1521`, 서비스 이름은 `XE` 또는 `ORCL` 등 본인 설치값), 자주 나는 오류 3가지(ORA-12514 서비스 이름, ORA-01017 계정, 서버 미실행).
- [ ] **Step 2:** 통합 확인: `server`에서 `./gradlew bootRun`, `web`에서 `npm run dev` 실행 후 `curl localhost:5173/api/session` → `{"connected":false}`; `curl -X POST localhost:5173/api/query -H 'Content-Type: application/json' -d '{"sql":"SELECT 1 FROM dual"}'` → `400 {"error":"먼저 데이터베이스에 연결하세요"}`.
- [ ] **Step 3:** `./gradlew test`와 `npm test -- --run` 전체 PASS 확인.
- [ ] **Step 4:** Commit `docs: how to run stage 1 locally`

**사용자 PC에서만 확인할 수 있는 것 (자동 테스트 범위 밖):** 실제 오라클 접속, `SELECT * FROM <실제 테이블>`, 한글 데이터 표시, 잘못된 비밀번호의 ORA-01017 메시지.
