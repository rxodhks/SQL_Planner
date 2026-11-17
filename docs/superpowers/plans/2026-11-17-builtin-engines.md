# 내장 DB(H2·DuckDB) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 외부 DB 없이 켜자마자 내장 H2(오라클식)로 쿼리를 쓰고 실행할 수 있게 하고, 연결 창에서 H2·DuckDB·오라클 중 고르게 한다.

**Architecture:** `EngineManager`(스프링 빈)가 현재 `SqlEngine` 하나를 들고 있고, 시작 시 H2에 연결한다. `H2Engine`·`DuckDbEngine`·`OracleEngine`은 모두 `JdbcEngine`을 상속한다. API는 엔진 종류를 받고 돌려준다.

**Tech Stack:** 기존 + `com.h2database:h2`(runtime), `org.duckdb:duckdb_jdbc:1.4.1.0`

**Spec:** `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md` §11

## Global Constraints
- 기본 데이터 폴더 `${user.home}/.sql-planner`, 속성 `sqlplanner.data-dir`로 바꿀 수 있음 (테스트는 임시 폴더).
- 엔진 이름: `H2` "내장 H2 · 오라클식", `DUCKDB` "내장 DuckDB · 분석용", `ORACLE` "오라클".
- 1단계 규칙 유지: 자동 커밋 끔, 최대 1,000행, 비밀번호 비저장, DB 메시지 그대로.

## Review Focus
1. 데이터 폴더가 없을 때 → 만들어서 연결 (Task 1)
2. 엔진을 바꿀 때 이전 엔진의 커밋 안 된 변경 → 롤백 후 끊음 (Task 1)
3. 오라클 연결 실패 시 → 기존 연결(H2)을 유지 (Task 1)
4. DuckDB가 `setMaxRows` 미지원이어도 1,000행 제한 동작 (Task 1)
5. 서버 재시작 후 내장 DB 테이블이 남아 있음 (Task 1)

### Task 1: 엔진 종류, H2·DuckDB 엔진, EngineManager
**Files:** Create `engine/EngineKind.java`, `engine/H2Engine.java`, `engine/DuckDbEngine.java`, `engine/EngineManager.java`, `engine/ConnectRequest.java`; Modify `SqlEngine.java`(+`EngineKind kind()`), `JdbcEngine.java`(setMaxRows 미지원 허용, 사용자·비밀번호 기본값), `OracleEngine.java`(@Component 제거), `build.gradle.kts`. Test: `engine/EngineManagerTest.java`, `engine/DuckDbEngineTest.java`.

**Interfaces (Produces):**
```java
public enum EngineKind { H2, DUCKDB, ORACLE;  String label(); boolean builtin(); }
public record ConnectRequest(EngineKind engine, String host, Integer port, String serviceName, String username, String password) {}
@Component public class EngineManager {
  EngineManager(@Value("${sqlplanner.data-dir:${user.home}/.sql-planner}") Path dataDir) // 생성 시 H2 연결
  SqlEngine current();                 // 항상 non-null
  void connect(ConnectRequest req);    // 실패 시 이전 엔진 유지, SqlEngineException
  void disconnect();                   // 현재 엔진 끊음 (current().isConnected() == false)
  String label();                      // 내장: 파일 경로, 오라클: user@host:port/service, 미연결: null
}
```
- [ ] RED: EngineManagerTest — `startsConnectedToH2`, `h2AcceptsOracleSyntax`(SELECT NVL(NULL,'x'), DECODE(1,1,'a'), SYSDATE FROM dual), `h2TablesSurviveRestart`(새 매니저로 다시 열어 commit된 행이 남음), `createsMissingDataDir`, `switchToDuckDbAndBack`(kind 확인, 각각 테이블 생성 가능), `failedOracleConnectKeepsCurrentEngine`(host "127.0.0.1", port 1 → 예외, current().kind()==H2 && isConnected), `switchingRollsBackUncommitted`. DuckDbEngineTest — `selectInsertUpdateCounts`, `maxRowsTruncatesEvenWithoutSetMaxRows`(range(1500) → 1000행 truncated), `commitAndRollback`.
- [ ] GREEN (CI), commit.

### Task 2: API가 엔진을 주고받음
**Files:** Modify `SessionController`, `QueryController`, `ApiTest`.
- `POST /api/session/connect` body = `ConnectRequest` JSON (`engine` 없으면 400 "엔진을 선택하세요"; ORACLE이면 기존 필드 필요).
- 응답/`GET /api/session`: `{connected, engine:"H2", engineLabel:"내장 H2 · 오라클식", label}`.
- `POST /api/engines` 없음; 화면은 고정 목록 사용.
- [ ] RED: 기존 ApiTest를 EngineManager 모의로 바꾸고 `sessionReportsBuiltinH2OnStart`, `connectDuckDbNeedsNoCredentials`, `connectWithoutEngine400` 추가. GREEN (CI), commit.

### Task 3: 화면 — 엔진 선택과 헤더
**Files:** Modify `api.ts`(`ConnectionInfo`→`ConnectRequest`에 `engine`, `SessionState.engineLabel`), `ConnectionDialog.tsx`, `App.tsx`, 테스트.
- 연결 창 맨 위에 라디오 3개(`내장 H2 · 오라클식` 기본 선택, `내장 DuckDB · 분석용`, `오라클`). 오라클일 때만 접속 입력칸 표시. 내장은 `연결` 버튼 바로 활성.
- 헤더: 초록 점 + `engineLabel` + `label`. 버튼 이름 `연결` → 연결된 상태에서는 `엔진 변경`(창 열기)과 `연결 해제`.
- [ ] RED/GREEN (vitest), commit.

### Task 4: E2E — 오라클 없이, 그리고 오라클로
**Files:** Modify `web/e2e/smoke.mjs`, `.github/workflows/e2e.yml`.
- 시작 직후(연결 창 없이) H2에서 CREATE/INSERT/LEFT JOIN/NVL/롤백 확인 → DuckDB로 바꿔 CREATE/SELECT → 오라클로 바꿔 기존 15개 시나리오.
- [ ] CI E2E PASS, commit.
