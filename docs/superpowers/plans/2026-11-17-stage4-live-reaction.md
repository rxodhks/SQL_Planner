# 4단계: 실시간 반응 기반 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** SQL을 입력하는 동안 "변화" 캔버스가 FROM/JOIN을 읽어 기준 테이블, 조인 대기 자리, 조인 테이블, 짝 연결선, NULL 행, 합쳐진 테이블을 바로바로 보여 준다.

**Architecture:** 화면은 입력창과 같은 Lezer 분석기로 커서가 있는 문장의 토큰을 읽어 `QueryShape`(기준 테이블, 조인 종류·테이블·조건)를 만든다. 테이블 구조(이름·컬럼)는 이미 받은 테이블 목록으로 즉시 그리고, 값은 서버의 대표 행 API에 150ms 멈춤 뒤 요청해 채운다. 서버는 화면이 보낸 이름을 테이블 목록과 대조해 직접 SELECT를 만들어 짝 있는 행·없는 행을 실제 DB에서 고른다. 애니메이션은 Motion 스프링.

**Tech Stack:** Spring Boot(SampleService), React 19, `@codemirror/lang-sql` Lezer 파서, `motion` (motion/react), Vitest, Playwright E2E.

**Spec:** `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md` (§7.3, §7.5, §8의 4단계)

## Global Constraints

- 타이핑 중 조회는 SELECT만, 서버가 만든 SQL만 실행한다. 화면이 보낸 SQL 문자열은 실행하지 않는다 (§7.5).
- 대표 행: 테이블당 최대 5행. JOIN이면 짝 있는 행과 없는 행이 섞이게 DB에서 고른다. 값은 DB에서 얻는다 (§7.3).
- 테이블 등장·자리 열림은 입력 즉시, 값이 필요한 반응은 입력이 멈춘 뒤 150ms에 요청, 응답 전에는 준비 동작 (§7.3).
- 쓰다 만 쿼리 때문에 캔버스가 비거나 깨지면 실패. 지원하지 않는 구문은 지원하는 부분까지 유지하고 "이 부분은 아직 시각화하지 않습니다" (§7.3, §2).
- 캔버스는 실제 결과와 다르게 보이면 안 된다 (§2).
- 테이블: 1px #30343E 선, 이름은 선 밖 글자. 짝은 파란 실선(#8AB4FF), 짝 없음은 주황 점선(#F2A65A)이 상대 테이블의 NULL 행으로. NULL은 글자 "NULL"로 표시 (§6, 사용자 피드백).
- 스프링은 목표를 살짝 지나쳤다 돌아오고, 행이 많은 테이블은 더 묵직하게 (§5). `prefers-reduced-motion`이면 애니메이션 끔.
- 대표 행 조회 시간 제한 3초, 실패해도 실행 버튼과 결과는 영향 없음.

## Review Focus

1. 한 문서에 문장이 여러 개(`;`)일 때 커서가 있는 문장만 캔버스에 반영되는가.
2. 별칭 없이 테이블 이름으로 쓴 ON(`orders.customer_id = customers.customer_id`), 순서를 뒤집은 ON(`c.x = o.y`), 소문자·큰따옴표 이름이 제대로 해석되는가.
3. ON 컬럼 타입이 달라 DB가 오류를 낼 때 캔버스가 비지 않고 이유를 보여 주는가.
4. 타이핑 중 요청이 늦게 도착해도 지난 응답이 새 상태를 덮지 않는가.
5. 연결이 끊긴 상태, 테이블 목록이 아직 없을 때 캔버스가 안내 문구를 보여 주는가.

각 항목의 테스트는 해당 작업에 넣는다 (1·2 → Task 2, 3 → Task 1·4, 4 → Task 3, 5 → Task 4).

---

### Task 1: 서버 대표 행 API

**Files:**
- Create: `server/src/main/java/dev/sqlvisual/api/SampleController.java`, `server/src/main/java/dev/sqlvisual/api/SampleService.java`
- Test: `server/src/test/java/dev/sqlvisual/api/SampleServiceTest.java`, `server/src/test/java/dev/sqlvisual/api/SampleControllerTest.java`

**Interfaces:**
- Produces:
  - `POST /api/sample/table` `{table}` → `{table, columns, rows}` (최대 5행)
  - `POST /api/sample/join` `{left, right, leftColumn, rightColumn}` → `{left:{table,columns}, right:{table,columns}, matched:[{left:[..], right:[..]}], leftOnly:[[..]], rightOnly:[[..]]}`
  - 이름은 테이블 목록과 대소문자 무시로 대조해 실제 이름으로 바꾼다. 없는 테이블·컬럼은 400 "ORDERS 테이블이 없습니다" / "ORDERS에 CUST 컬럼이 없습니다".

- [ ] 테스트(H2 파일 DB): 테이블 표본 5행 제한, 소문자 이름 허용, 없는 테이블 400
- [ ] 테스트: JOIN 표본 — matched ≤ 5 − leftOnly 수, leftOnly ≤ 2 (짝 없는 C99 포함), rightOnly ≤ 2 (주문 없는 고객), 왼쪽 키가 NULL인 행은 leftOnly
- [ ] 테스트: 타입이 다른 컬럼 조인 → DB 오류 메시지가 400으로
- [ ] 구현: `SELECT * FROM L`(5), `SELECT l.* FROM L l WHERE NOT EXISTS (SELECT 1 FROM R r WHERE r.rc = l.lc)`(2), `SELECT r.* … NOT EXISTS …`(2), `SELECT l.*, r.* FROM L l INNER JOIN R r ON l.lc = r.rc`(5 − leftOnly). 이름은 `JdbcEngine.quote`. 각 3초 제한.
- [ ] CI에서 RED → GREEN 확인 후 커밋

### Task 2: 쓰다 만 쿼리 읽기 (`queryShape.ts`)

**Files:** Create `web/src/live/queryShape.ts`, Test `web/src/live/queryShape.test.ts`

**Interfaces:**
- Produces: `readShape(doc: string, cursor: number, tables: TableInfo[]): QueryShape`
  ```ts
  type Slot = { kind: 'table'; table: TableInfo; alias: string | null } | { kind: 'typing'; text: string } | { kind: 'waiting' }
  type JoinKind = 'LEFT' | 'INNER' | 'RIGHT' | 'FULL'
  type QueryShape =
    | { state: 'empty' }                      // FROM 전
    | { state: 'other'; keyword: string }     // SELECT가 아닌 문장
    | { state: 'select'; base: Slot; join: null | { kind: JoinKind; table: Slot; on: null | { left: string; right: string } }; note: string | null }
  ```
  `on.left`은 기준 테이블 컬럼, `on.right`은 조인 테이블 컬럼(실제 이름).

- [ ] 테스트: 상태표 그대로 — `FROM orders`, `LEFT JOIN`(대기), `LEFT JOIN customers`(조건 대기), ON 완성, `JOIN`=INNER, `LEFT OUTER JOIN`, `FULL`, 테이블 이름 입력 중(`typing`), 지우면 되돌아감
- [ ] 테스트: 별칭/AS/테이블 이름 한정/뒤집힌 ON/한정자 없는 컬럼/소문자·큰따옴표 이름
- [ ] 테스트: 여러 문장 중 커서 문장, 주석·문자열 속 키워드 무시
- [ ] 테스트: 지원 밖 — FROM 서브쿼리, 쉼표 조인, 두 번째 JOIN, ON의 AND/비등호, USING, CROSS JOIN → 지원 부분 + note
- [ ] 구현 (Lezer 토큰 순회), 통과, 커밋

### Task 3: 대표 행 불러오기 훅 (`useSamples.ts`)

**Files:** Create `web/src/live/useSamples.ts`, Modify `web/src/api.ts` (sampleTable, sampleJoin), Test `web/src/live/useSamples.test.tsx`

**Interfaces:**
- Consumes: `QueryShape`
- Produces: `useSamples(shape, enabled): { base: Load<TableSample>; right: Load<TableSample>; join: Load<JoinSample> }`, `Load<T> = { status: 'idle' | 'loading' | 'ready' | 'error'; data?: T; error?: string }`

- [ ] 테스트(가짜 시계): 150ms 전에는 요청 없음, 이후 한 번; 같은 키는 캐시; 늦게 온 옛 응답은 무시; 오류는 error 상태
- [ ] 구현, 통과, 커밋

### Task 4: 변화 캔버스 (`ChangeCanvas.tsx`)

**Files:** Create `web/src/live/ChangeCanvas.tsx`, `web/src/live/ChangeCanvas.css`, Test `web/src/live/ChangeCanvas.test.tsx`; `npm i motion`

- [ ] 테스트: 안내 문구(연결 안 됨/FROM 전/SELECT 아님), 기준 테이블과 "조인할 테이블 입력 대기", 조인 테이블과 "ON 조건 입력 대기", ON 완성 시 연결선 수 = 짝 수, NULL 행과 점선, 합쳐진 테이블 행(LEFT 5, INNER 짝만), 조인 종류 변경 즉시 반영, 오류 시 이유 표시, note 표시
- [ ] 구현 (Motion 스프링, 행 26px 고정으로 선 좌표 계산, reduced motion), 통과, 커밋

### Task 5: 화면 연결, E2E, 데모

**Files:** Modify `web/src/App.tsx`, `web/e2e/smoke.mjs`, README; 데모 사본(api.ts의 alasql 구현에 sample 함수)

- [ ] App: `readShape(sqlText, selection.to, tables)` → `useSamples` → `ChangeCanvas`
- [ ] E2E(H2): `FROM R_ORDERS` → 표 등장, `LEFT JOIN` → 대기, `R_CUSTOMERS r2` → 조건 대기, ON 완성 → 선·NULL 행·합쳐진 테이블, LEFT→INNER로 고치면 NULL 행 사라짐
- [ ] 전체 테스트·빌드·린트, CI·E2E, 데모 재게시, 커밋
