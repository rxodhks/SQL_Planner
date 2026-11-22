# SQL Planner

쿼리를 쓰는 동안 테이블이 그 쿼리에 맞게 바로 변하는 SQL 프로그램입니다. 외부 DB가 없어도 내장 DB(H2·DuckDB)로 바로 쓸 수 있고, 오라클에 연결할 수 있습니다.

- 설계서: `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md`
- 단계별 제작 계획: `docs/superpowers/plans/`

## 구조

```
web/     React 화면 (Vite)            http://localhost:5173
server/  Java Spring Boot 서버        http://localhost:8080
         ├ 내장 H2(오라클식) · DuckDB   ~/.sql-planner
         └ 오라클 DB (JDBC, 선택)
```

화면은 `/api`로 시작하는 요청을 서버(127.0.0.1:8080)로 넘깁니다. 서버는 DB와 연결 하나를 유지합니다.

## 필요한 것

- JDK 21 이상 (25도 됩니다. 21이 없으면 첫 빌드 때 JDK 21을 자동으로 내려받습니다)
- Node.js 22 이상
- 오라클에 연결하려면: 실행 중인 오라클 DB와 접속 가능한 계정 (없어도 내장 DB로 사용 가능)

## 실행 방법

터미널 두 개를 엽니다.

**1. 서버**

```bash
cd server
gradlew.bat bootRun        # macOS·Linux는 ./gradlew bootRun
```

`Started SqlVisualApplication` 이 보이면 준비된 것입니다. IntelliJ에서는 `server` 폴더를 열고 `SqlVisualApplication`을 실행해도 됩니다.

**2. 화면**

```bash
cd web
npm install                # 처음 한 번만
npm run dev
```

브라우저에서 http://localhost:5173 을 엽니다.

**3. 접속**

처음에는 내장 H2에 연결된 상태로 열립니다. 오라클을 쓰려면 상단의 **엔진 변경**을 누르고 **오라클**을 고른 뒤 접속 정보를 입력합니다.

| 항목 | 예시 |
|---|---|
| 호스트 | `localhost` |
| 포트 | `1521` |
| 서비스 이름 | `XE` (설치에 따라 `XEPDB1`, `FREE`, `FREEPDB1`, `ORCL` 등) |
| 사용자 이름 / 비밀번호 | 본인 계정 |

연결되면 SQL을 입력하고 **실행** 또는 `Ctrl+Enter`를 누릅니다. 커서가 있는 문장 하나만 실행되고, 일부를 선택하고 실행하면 선택한 부분만 실행됩니다. **스크립트**(`F5`)는 입력창의 모든 문장을 위에서부터 차례로 실행하고, 오류가 나면 그 문장에서 멈춥니다. `DROP`·`TRUNCATE`와 WHERE 없는 `DELETE`·`UPDATE`는 실행 전에 한 번 묻습니다(기본 선택은 취소).

### PL/SQL (오라클)

SQL Developer와 같은 규칙으로 문장을 나눕니다.

- SQL 문장은 `;`에서 끝납니다. `DECLARE`·`BEGIN` 블록과 `CREATE PROCEDURE·FUNCTION·PACKAGE·TRIGGER·TYPE`은 안에 `;`가 있으므로 `/`만 있는 줄(또는 입력 끝)에서 끝납니다.
- `DBMS_OUTPUT.PUT_LINE`으로 출력한 내용은 결과 아래 **출력**에 늘 보입니다(`SET SERVEROUTPUT ON`은 필요 없지만 써도 됩니다). 오류가 나도 그 전까지의 출력은 함께 보입니다.
- 프로시저·함수 등을 만들 때 컴파일 오류가 있으면 입력창 기준 줄·칸과 함께 보여 주고, 누르면 그 줄로 이동합니다.
- `EXEC 프로시저(…)`는 `BEGIN … END;`로 바꿔 실행합니다. `SHOW ERRORS`는 필요 없고, 그 밖의 SQL*Plus 명령(`SPOOL` 등)은 실행하지 않고 알려 줍니다.
- PL/SQL은 오라클 문법이라 내장 H2·DuckDB에서는 실행되지 않습니다.

실행·커밋·롤백 버튼은 쿼리 입력창 왼쪽 위에 있습니다. 영역 사이 경계선을 끌면 테이블 목록·쿼리 입력창·변화·결과·관계도의 크기를 바꿀 수 있고(경계선을 고르고 방향키로도 가능), 바꾼 크기는 다음에 열 때도 유지됩니다. 경계선을 더블클릭하면 기본 크기로 돌아갑니다.

오른쪽 관계도는 ERD 모양으로 그립니다. 테이블 상자에는 관계에 쓰인 컬럼(🔑 참조되는 컬럼, FK 참조하는 컬럼)만 보이고, `+N개`를 누르면 나머지 컬럼도 펼쳐집니다. 선은 부모 컬럼 줄에서 자식 컬럼 줄로 직각으로 이어지고, 자식 쪽 끝에 까마귀발(여러 행)이 붙습니다. 배치는 [ELK](https://eclipse.dev/elk/)가 선의 교차를 최소로 줄이며, 구조상 피할 수 없는 교차는 작은 반원(⌒)으로 넘어갑니다. 왼쪽 목록에서 테이블을 고르면 그 테이블이 속한 연결된 묶음만 그리고, 관계도 아래 관계 목록도 그 묶음 안의 관계만 보여 줍니다(예: `ORDERS이(가) 속한 묶음의 관계 3개 · 전체 8개`). 창이 좁으면 끌어서 옮기고 휠로 확대하거나, 관계도 오른쪽 위의 ⤢ 버튼으로 크게 볼 수 있습니다.

### 입력하는 대로 바뀌는 변화 캔버스

실행하지 않아도 입력창 아래 **변화** 영역이 지금 쓰고 있는 문장(커서가 있는 문장)을 읽어 바로 바뀝니다.

| 입력 | 캔버스 |
|---|---|
| `FROM orders o` | ORDERS가 대표 행(최대 5행)과 함께 나타남 |
| `LEFT JOIN` | 옆에 "조인할 테이블 입력 대기" 자리가 열림 |
| `LEFT JOIN customers c` | CUSTOMERS가 들어오고 "ON 조건 입력 대기" |
| `ON o.customer_id = c.customer_id` | 짝끼리 파란 선으로 이어지고, 짝 없는 행은 주황 점선으로 NULL 행에 연결, 합쳐진 테이블이 생김 |
| `LEFT`를 `INNER`·`RIGHT`·`FULL`로 고침 | NULL 행이 생기거나 사라짐 |
| `ON … AND c.city = '서울'`, `ON o.amount > c.limit` | 여러 조건, `=`가 아닌 조건도 쓴 그대로 DB가 행 쌍마다 판정해 짝을 정함 |
| `CROSS JOIN`, `FROM a, b` | 조건 없이 모든 조합이 짝이 됨. 쉼표로 이으면 모든 조합을 만든 뒤 WHERE가 거르는 모습이 보임 |
| `USING (customer_id)`, `NATURAL JOIN` | 같은 이름의 컬럼끼리 짝지음. 합쳐지는 컬럼을 알려 주고, 한정자 없이 쓴 그 컬럼은 DB에 보낼 때 같은 뜻으로 바꿔 판정 |
| `FROM orders a JOIN orders b ON …` | 같은 테이블을 별칭 둘로 불러 서로 잇는 셀프 조인이라고 알림 |
| `… JOIN order_items i ON …` (셋째 테이블) | 앞에서 이은 결과(`ORDERS ⋈ CUSTOMERS`)가 왼쪽 표가 되고, 거기에 다음 테이블이 이어짐. 마지막 조건을 쓰는 동안에도 앞 결과가 보임 |
| `WHERE` | 걸러질 표의 행이 차례로 은은하게 빛나며 대기, 대표 행 값으로 만든 조건 예 |
| `WHERE o.amount >= 30000` | 조건에 맞지 않는 행이 빠지고 "대표 행 5개 중 2개가 빠졌습니다"처럼 알려 줌. JOIN이면 합쳐진 테이블에서 빠지고 그 짝의 선이 흐려짐 |
| `ORDER BY o.amount DESC` | 행이 새 순서로 미끄러지듯 자리를 옮김. JOIN이면 합쳐진 테이블에서 짝 없는 행까지 한 줄로 정렬 |
| `SELECT o.order_id, c.name …` | 고른 컬럼은 진하게, 나머지는 흐리게. 식·함수 안의 컬럼도 고른 것으로 봄. `SELECT`를 먼저 써도 `FROM` 뒤 테이블에 적용 |
| `GROUP BY o.customer_id` + `COUNT(*)` | 대표 행이 같은 값끼리 같은 색으로 모이고, 아래 **그룹 결과**에 그룹마다 한 행이 나타남(`12행 → 1행`). 그룹 값은 전체 데이터로 DB가 계산해 실제 결과와 같음. `HAVING`에서 빠지는 그룹은 지워진 줄로, `ORDER BY`는 그룹 순서로. 집계만 쓰면 모든 행이 한 행으로 |
| `o.amount * 2 AS twice`, `CASE WHEN …`, `NVL(…)` | 오른쪽에 **SELECT 결과**가 생기고, 식으로 새로 생긴 컬럼이 강조색으로 밀려 들어옴. 값은 대표 행마다 DB가 계산(오라클 함수도 오라클이 계산) |
| `SELECT DISTINCT c.city` | 같은 값의 대표 행이 같은 색으로 묶이고, **중복 제거 결과**에서 한 행으로 합쳐짐(`2행 → 1행`). 중복을 뺀 전체 행 수는 DB가 셈 |
| `FETCH FIRST 3 ROWS ONLY`, `OFFSET 2 ROWS`, `LIMIT 3` | **결과**에 실제 결과 순서의 번호와 함께 잘리는 곳 근처 행이 나옴. 남는 행은 그대로, 잘리는 행은 붉은 점선 아래로 흐려지며 줄이 그어지고, OFFSET으로 건너뛰는 행은 흐리게. 남는 행 수는 쓴 문법 그대로 DB가 세므로 그 DB가 받지 않는 문법이면 오류가 보임 |
| `WHERE ROWNUM <= 3 ORDER BY …` | 읽은 순서로 3행을 자른 뒤, 남은 행만 정렬한 **정렬한 결과**를 따로 보여 줌(ROWNUM은 ORDER BY보다 먼저 적용됨). `ROWNUM = 2`처럼 행이 나오지 않는 조건은 이유를 알려 줌 |
| `WHERE o.customer_id IN (SELECT …)` | 서브쿼리를 DB가 먼저 실행한 결과가 **IN 서브쿼리 결과**로 나오고, 바깥 행은 그 결과로 걸러짐. `EXISTS`·비교·`ANY`·`ALL`도 하는 일을 알려 줌 |
| `WHERE EXISTS (SELECT … WHERE o.customer_id = c.customer_id)` | 바깥 행을 부르는 상관 서브쿼리는 행마다 다시 실행된다고 알리고, 행마다 통과 여부는 DB가 판정 |
| `FROM (SELECT … GROUP BY …) v` | 인라인 뷰를 DB가 먼저 실행해 컬럼을 알아내고 테이블처럼 그림. 조인·WHERE·ORDER BY도 그대로 |
| `(SELECT COUNT(*) FROM … ) AS cnt` | 스칼라 서브쿼리 값은 행마다 DB가 계산해 **SELECT 결과**에 나옴(안쪽 COUNT를 바깥 GROUP BY로 보지 않음) |
| `WITH t AS (SELECT …) SELECT … FROM t` | WITH 절을 모든 미리보기 조회 앞에 붙여 DB가 실행. WITH 이름은 테이블처럼 그려지고 조인·WHERE·GROUP BY와 함께 써도 됨 |
| `… UNION / UNION ALL / INTERSECT / MINUS(EXCEPT) …` | SELECT마다 결과와 최종 결과를 나란히. 최종 결과에서 빠지는 행은 흐리게(DB가 판정, NULL끼리도 같게), UNION은 합쳐진 중복 수를 알려 줌 |
| `ROW_NUMBER() OVER (PARTITION BY … ORDER BY …)`, `SUM(…) OVER (…)` | 값은 대표 행 몇 개가 아니라 전체 결과로 DB가 계산. 같은 파티션은 같은 색으로 붙여 보여 주고, 함수마다 하는 일을 설명 |
| `GROUP BY ROLLUP(…)`, `CUBE(…)`, `GROUPING SETS(…)` | 소계·총계 행을 DB가 전체 데이터로 계산해 표시(묶음마다 집계해 합치므로 ROLLUP 문법이 없는 H2에서도 동작) |
| 오라클 `(+)` 조인 | 쉼표 조인 + `a = b(+)`를 LEFT/RIGHT JOIN으로 읽어 짝 그림으로 |
| `START WITH … CONNECT BY` | DB가 LEVEL을 붙여 펼친 **계층 결과**(단계만큼 들여쓰기, 시작 행마다 같은 색) |
| `FETCH … PERCENT` / `WITH TIES`, `PIVOT`·`UNPIVOT` | 남는 행 수를 DB가 세어 자르는 곳 표시, 무엇을 펼치는지 설명 |
| GROUP BY와 함께 쓴 DISTINCT·행 개수 제한·분석 함수, GROUP BY 없는 HAVING | 그룹 결과 표 위에 중복으로 빠지는 그룹(노란 줄)·잘리는 그룹·분석 함수 값(새 컬럼)·한 그룹 판정 |
| 큰 테이블(전체 계산이 3초를 넘길 때) | 첫 테이블을 1,000행씩 나눠 계산하고, 표 안의 ‹ 1 / N ›로 구간을 넘김(보이는 행만 그림) |
| 그 밖의 모든 조회(VALUES 등) | 다 쓴 문장을 DB가 그대로 실행한 **최종 결과 표**가 입력할 때마다 바뀜. 틀린 쿼리면 `SQL 오류: …` |
| `MERGE`, `INSERT ALL/FIRST` | 실행하지 않고 바뀌는·지워지는·들어갈 행 미리보기(대상 한 행에 원본 여러 행이 맞으면 DB가 거부한다고 알림) |
| `CREATE TABLE/VIEW/INDEX/SEQUENCE`, `DROP`, `TRUNCATE`, `RENAME`, `ALTER TABLE` | 실행하지 않고 바뀔 모습: 새 테이블·새 컬럼에 들어갈 값·지워질 행·제약(PK/UNIQUE/CHECK/NOT NULL/FK)을 어기는 행 |
| `COMMIT`·`ROLLBACK [TO]`·`SAVEPOINT` | 무엇을 확정·되돌리는지 설명 |
| **되돌리며 미리보기** 버튼 | INSERT·UPDATE·DELETE·MERGE·PL/SQL을 실제로 실행한 뒤 세이브포인트까지 되돌리고 늘어난·줄어든 행을 보여 줌. DDL·COMMIT처럼 되돌릴 수 없는 문장은 막음 |
| `DELETE`·`UPDATE`·`INSERT` | 실행하지 않고 바뀔 행만 미리 보여 줌: 지워질 행은 빨강, 바뀔 행은 노랑(`52000 → 57200`처럼 전 → 후), 추가될 행은 초록(값을 주지 않은 칸은 기본값). 같은 조건의 조회로 DB에 물어 데이터는 바뀌지 않음 |

- 대표 행은 서버가 실제 DB에서 짝 있는 행과 없는 행을 섞어 고릅니다. 큰 테이블에서도 빠르도록 각 테이블의 앞쪽 200행 안에서 고르고, 짝이 있는지는 상대 테이블 전체와 비교합니다. 입력이 0.15초 멈추면 묻고, 타이핑 중에는 SELECT만 조회하며 커밋하지 않습니다.
- WHERE 판정은 DB가 합니다. 쓰다 만 조건(`>`·`AND`로 끝남, 닫히지 않은 따옴표·괄호)은 묻지 않고, 데이터를 바꿀 수 있는 조건(DELETE 같은 단어, 시퀀스 NEXTVAL, 부작용 있는 함수)은 입력 중에 실행하지 않습니다.
- ORDER BY 순서도 DB가 정합니다(NULL 위치, 문자 정렬 규칙이 DB마다 다르므로). `ORDER BY 2` 같은 위치 번호와 SELECT의 별칭은 그 식으로 바꿔 묻고, 없는 번호면 이유를 보여 줍니다.
- 변경 문장의 기본 미리보기는 실행하지 않고 DB에 물어 추정합니다. 되돌리며 미리보기는 실제로 실행하므로, 부른 프로시저 안의 COMMIT과 시퀀스 값(NEXTVAL)은 되돌려지지 않습니다. DuckDB는 세이브포인트가 없어 되돌리며 미리보기를 쓸 수 없습니다.
- 변화 칸은 대표 행으로 그립니다. 전체 계산이 3초를 넘기면 첫 테이블만 1,000행 구간으로 나누고(조인한 테이블은 전체), 구간 순서는 DB가 읽는 순서입니다. 최종 결과 표는 문장 전체를 실행하므로 나누지 않고, 시간을 넘기면 실행 버튼으로 결과 칸에서 확인하도록 안내합니다.
- 테이블 목록에 있는 테이블만 미리 볼 수 있습니다(`dual` 같은 시스템 테이블은 안내만 표시).

## 알아 둘 점

- **자동 커밋이 꺼져 있습니다.** `INSERT`·`UPDATE`·`DELETE` 후에는 헤더의 **커밋**을 눌러야 저장됩니다. **롤백**을 누르거나 연결을 끊으면 커밋하지 않은 변경은 취소됩니다.
- 결과는 한 페이지에 최대 1,000행까지 보여 주고, 더 많으면 결과 칸 아래에서 페이지를 넘깁니다(데이터를 바꿀 수 있는 문장의 결과는 처음 1,000행만).
- 비밀번호는 서버 메모리에만 있고 파일이나 로그에 남지 않습니다.

## 자주 나는 오류

| 메시지 | 원인과 해결 |
|---|---|
| `ORA-12514` (listener does not currently know of service) | 서비스 이름이 다릅니다. `lsnrctl status`로 서비스 이름을 확인하세요. 21c XE는 보통 `XEPDB1` 또는 `XE`입니다. |
| `ORA-01017` (invalid username/password) | 계정 또는 비밀번호가 틀렸습니다. 12c 이상에서 공통 사용자는 `C##`로 시작합니다. |
| 서버에 연결할 수 없습니다 | 서버(`bootRun`)가 실행 중인지 확인하세요. |

## 테스트

```bash
cd server && ./gradlew test     # 서버 (H2 오라클 호환 모드로 실행)
cd web && npm test -- --run     # 화면
```

GitHub에 올리면 Actions가 두 테스트를 자동으로 실행합니다.
