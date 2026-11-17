# 5단계-1: WHERE 반응 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** WHERE를 쓰면 캔버스가 걸러질 준비를 하고, 조건이 완성되면 대표 행 중 조건에 맞지 않는 행이 빠진다.

**Architecture:** 화면은 커서 문장의 WHERE 절 원문과 "완성된 것 같은지"를 읽는다. 완성되면 150ms 뒤 서버에 같은 대표 행과 행마다의 통과 여부(keep)를 묻는다. 서버는 사용자가 쓴 별칭으로 테이블을 부르는 SELECT를 만들고 `CASE WHEN (조건) THEN 1 ELSE 0 END` 열을 덧붙여 DB가 직접 판정하게 한다. 대표 행은 WHERE가 없을 때와 같은 방식으로 고르므로 행이 바뀌지 않고, 맞지 않는 행만 빠진다.

**Spec:** `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md` §7.3(WHERE 두 줄), §7.5

## Global Constraints

- 판정은 DB가 한다(화면에서 흉내 내지 않음). 조건은 사용자가 쓴 그대로 DB에 보낸다.
- 타이핑 중 데이터가 바뀌면 실패: 조건에 `;`, DML·DDL·트랜잭션 키워드, 시퀀스 NEXTVAL, 부작용 있는 함수(H2 CSVWRITE·FILE_WRITE·LINK_SCHEMA, 오라클 DBMS_·UTL_ 패키지)가 있으면 서버가 실행하지 않고 400. 화면도 같은 판단으로 안내만 한다.
- 별칭은 식별자 형태(따옴표 이름 포함)만 받는다.
- 조건이 쓰다 만 상태(연산자·AND·OR·괄호·따옴표로 끝남, BETWEEN 뒤 AND 없음)면 묻지 않는다.
- JOIN이 있는데 ON이 아직이면 WHERE를 반영하지 않고 그 이유를 안내한다.
- DB 오류는 지우지 말고 회색 안내로("WHERE 조건을 아직 확인할 수 없습니다: …"), 행은 걸러지기 전 상태 유지.

## Review Focus

1. LEFT JOIN에서 짝 없는 행(오른쪽이 NULL)도 조건으로 판정되는가(`WHERE c.city = '서울'`이면 빠져야 함).
2. 조건의 문자열 안 `;`나 `delete` 같은 글자는 막지 않는가.
3. 별칭 없이 테이블 이름으로 부른 조건(`orders.amount > 1`)이 되는가.
4. 대표 행 5개가 모두 빠질 때 캔버스가 비어 보이지 않고 안내하는가.
5. WHERE를 지우면 빠졌던 행이 돌아오는가.

---

### Task 1: 서버 — keep 판정과 조건 검사
- `WhereGuard.check(String where)`: 문자열·따옴표 이름·주석을 빼고 `;`와 금지 단어 검사 → `SqlEngineException`
- `SampleService.table(name, where, alias)`, `join(…, where, leftAlias, rightAlias)`; 응답에 `keep`(table), `Pair.keep`, `leftOnlyKeep`, `rightOnlyKeep` (조건 없으면 null)
- 짝 없는 행은 `LEFT JOIN … WHERE 상대키 IS NULL`로 골라 상대 열이 NULL인 채로 판정
- 테스트(H2): 테이블 keep, JOIN 세 묶음 keep, 짝 없는 왼쪽 행이 c.city 조건에서 빠짐, 별칭 없이 테이블 이름, 금지 단어 400, 문자열 속 금지 단어 허용, 쓰다 만 조건 DB 오류 400, 조건 없으면 기존과 같음

### Task 2: 화면 — WHERE 읽기 (`queryShape`)
- `where: null | { text: string; qualifier 정보는 base/join 슬롯에서; complete: boolean; blocked: boolean }`
- WHERE를 note에서 뺀다. GROUP BY 등은 그대로 안내.
- 테스트: 절 끝 찾기(GROUP/ORDER/괄호 안 ORDER는 무시), 완성 판정, 금지 단어, 문자열 속 단어

### Task 3: 화면 — 걸러진 표본 불러오기 (`useSamples`)
- `filtered: Load<TableSample | JoinSample>`: WHERE가 완성되고(JOIN이면 ON까지) 막히지 않았을 때만

### Task 4: 화면 — 캔버스 반응 (`ChangeCanvas`)
- WHERE 대기: 걸러질 표(기준 또는 합쳐진 테이블)가 살짝 출렁이며 대기, 안내와 예(대표 행 값으로 만든 `WHERE o.AMOUNT >= 31000`)
- 판정 도착: keep=false 행이 미끄러지며 빠지고, "대표 행 5개 중 2개가 조건에 맞지 않아 빠졌습니다", JOIN이면 빠진 짝의 연결선이 흐려짐
- 모두 빠지면 "대표 행 중 조건에 맞는 행이 없습니다"
- 막힌 조건/오류/ON 먼저 안내

### Task 5: 연결, E2E, 데모, 검증
- App 연결, README 표에 WHERE 두 줄, E2E(H2: 기준 테이블 WHERE, LEFT JOIN + WHERE c.NAME), 데모 엔진에 keep 판정
