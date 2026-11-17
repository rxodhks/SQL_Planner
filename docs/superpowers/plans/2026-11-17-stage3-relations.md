# 3단계: 관계 분석과 연결된 테이블 함께 보기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 테이블 사이의 관계(DB 외래 키 + 값으로 추정 + 직접 추가)를 찾아 오른쪽 관계도에 그리고, 테이블을 고르면 직접·간접으로 이어진 테이블이 함께 강조되며 왼쪽 목록은 연결된 묶음별로 보인다.

**Architecture:** 서버 `RelationService`가 엔진에서 외래 키를 읽고, 값 포함 비율로 관계를 추정하고, 사용자가 추가·숨긴 관계를 `{dataDir}/relations.json`에 엔진별로 저장해 합친다. 화면은 관계 목록으로 연결된 묶음을 계산하고(순수 함수), React Flow로 관계도를 그린다.

**Tech Stack:** 기존 + `@xyflow/react`

**Spec:** `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md` §7.2, §6

## Global Constraints
- 관계 방향: from = 값을 참조하는 쪽(자식 컬럼), to = 유일한 값을 가진 쪽(부모 컬럼). 연결 묶음 계산은 방향 무시.
- 종류: `DECLARED`(외래 키, 실선), `INFERRED`(추정, 점선 + 일치율 %), `MANUAL`(직접 추가, 실선 + "직접").
- 추정 조건: 서로 다른 테이블, 같은 타입 계열(숫자끼리·문자끼리, 날짜·CLOB 제외), 부모 컬럼이 NULL 아닌 값 1개 이상이고 모두 다름, 자식 컬럼의 서로 다른 값 2개 이상 중 90% 이상이 부모 값에 있음. 일치율 = 부모에 있는 자식 고유값 수 / 자식 고유값 수.
- 후보 순서: 이름이 같은 쌍 → 자식 이름이 부모 이름으로 끝나거나 둘 다 `_ID`로 끝나며 앞부분이 같은 쌍 → 나머지. 이름이 안 맞는 쌍은 전체 컬럼 60개 이하일 때만 보고, 검사 쿼리는 모두 합쳐 200개까지, 쿼리마다 5초 제한.
- 외래 키와 같은 쌍은 추정에서 뺀다. 같은 쌍이 여러 종류면 DECLARED > MANUAL > INFERRED 하나만.
- 관계 id: `{fromTable}.{fromColumn}->{toTable}.{toColumn}` (대문자 그대로).
- 저장 범위(scope): `{엔진 종류}|{EngineManager.label()}`.
- 화면: 목록은 "연결된 묶음 · N"(묶음마다 이름순), "연결 없음 · N". 관계도는 모든 테이블을 캡슐 노드로, 선택한 테이블은 강조색 채움, 같은 묶음은 일반, 나머지는 흐리게. 선을 누르면 설명과 [지우기](DECLARED 제외). "관계 추가": 자식 테이블·컬럼 → 부모 테이블·컬럼.

## Review Focus
1. 관계 분석 중 사용자의 커밋 안 된 변경이 커밋되지 않음 (Task 1)
2. 숫자 컬럼과 문자 컬럼 비교로 DB 오류가 나지 않음 (Task 1)
3. 테이블이 없거나 하나뿐일 때 빈 관계도와 안내 (Task 4)
4. 지운 추정 관계가 다시 계산해도 돌아오지 않음, 서버를 다시 켜도 유지 (Task 2)
5. 이름에 소문자·한글이 있는 테이블(DuckDB 등)도 분석 쿼리가 동작 (Task 1)

### Task 1: 엔진 — 외래 키 읽기와 관계 추정
Create `engine/Relation.java`, `engine/RelationInference.java`; Modify `SqlEngine`, `JdbcEngine`. Test `engine/RelationInferenceTest.java`.
```java
public record Relation(String id, Endpoint from, Endpoint to, Kind kind, Double matchRate) {
  public enum Kind { DECLARED, INFERRED, MANUAL }
  public record Endpoint(String table, String column) {}
  public static Relation of(Endpoint from, Endpoint to, Kind kind, Double rate)  // id 생성
}
List<Relation> SqlEngine.declaredRelations();
QueryResult SqlEngine.execute(String sql, int maxRows, int timeoutSeconds);   // 기존 execute는 제한 없음
RelationInference.infer(SqlEngine engine, List<TableInfo> tables, Set<String> skipIds) -> List<Relation>
```
### Task 2: 서버 — RelationService와 API
Create `api/RelationService.java`, `api/RelationController.java`. Test `api/RelationApiTest.java`.
- `GET /api/relations` → `[{id, from:{table,column}, to:{table,column}, kind, matchRate}]`
- `POST /api/relations` `{from:{table,column}, to:{table,column}}` → 추가된 관계; 없는 테이블·컬럼 → 400 "ORDERS.X 컬럼이 없습니다"
- `DELETE /api/relations/{id}` → INFERRED는 숨김, MANUAL은 삭제, DECLARED는 400 "DB에 정의된 외래 키는 여기서 지울 수 없습니다"
### Task 3: 화면 — 묶음 계산과 목록
Create `graph.ts`(+test): `connectedGroups(tables: string[], relations: Relation[]): { groups: string[][]; alone: string[] }`, `groupOf(table, groups)`. Modify `TableList`(묶음별, 선택), `api.ts`, `App.tsx`(relations 상태, 선택 테이블).
### Task 4: 화면 — 관계도
Create `components/RelationPanel.tsx`(+css, test), `layout.ts`(+test): `layoutTables(tables, relations, groups) -> Record<string,{x,y}>`. React Flow 캡슐 노드, 선 종류별 스타일, 선 선택 시 설명·지우기, 관계 추가 폼, 범례, 빈 상태 "관계를 찾을 테이블이 2개 이상 필요합니다".
### Task 5: E2E
H2에 외래 키 있는 테이블 + 외래 키 없는 CSV 테이블 → 목록 묶음, 관계도 노드·일치율, 추정 관계 지우기, 직접 추가.
