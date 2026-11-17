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

- JDK 21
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

연결되면 SQL을 입력하고 **실행** 또는 `Ctrl+Enter`를 누릅니다. 일부를 선택하고 실행하면 선택한 부분만 실행됩니다.

실행·커밋·롤백 버튼은 쿼리 입력창 왼쪽 위에 있습니다. 영역 사이 경계선을 끌면 테이블 목록·쿼리 입력창·변화·결과·관계도의 크기를 바꿀 수 있고(경계선을 고르고 방향키로도 가능), 바꾼 크기는 다음에 열 때도 유지됩니다. 경계선을 더블클릭하면 기본 크기로 돌아갑니다.

### 입력하는 대로 바뀌는 변화 캔버스

실행하지 않아도 입력창 아래 **변화** 영역이 지금 쓰고 있는 문장(커서가 있는 문장)을 읽어 바로 바뀝니다.

| 입력 | 캔버스 |
|---|---|
| `FROM orders o` | ORDERS가 대표 행(최대 5행)과 함께 나타남 |
| `LEFT JOIN` | 옆에 "조인할 테이블 입력 대기" 자리가 열림 |
| `LEFT JOIN customers c` | CUSTOMERS가 들어오고 "ON 조건 입력 대기" |
| `ON o.customer_id = c.customer_id` | 짝끼리 파란 선으로 이어지고, 짝 없는 행은 주황 점선으로 NULL 행에 연결, 합쳐진 테이블이 생김 |
| `LEFT`를 `INNER`·`RIGHT`·`FULL`로 고침 | NULL 행이 생기거나 사라짐 |
| `WHERE` | 걸러질 표의 행이 차례로 은은하게 빛나며 대기, 대표 행 값으로 만든 조건 예 |
| `WHERE o.amount >= 30000` | 조건에 맞지 않는 행이 빠지고 "대표 행 5개 중 2개가 빠졌습니다"처럼 알려 줌. JOIN이면 합쳐진 테이블에서 빠지고 그 짝의 선이 흐려짐 |

- 대표 행은 서버가 실제 DB에서 짝 있는 행과 없는 행을 섞어 고릅니다. 큰 테이블에서도 빠르도록 각 테이블의 앞쪽 200행 안에서 고르고, 짝이 있는지는 상대 테이블 전체와 비교합니다. 입력이 0.15초 멈추면 묻고, 타이핑 중에는 SELECT만 조회하며 커밋하지 않습니다.
- WHERE 판정은 DB가 합니다. 쓰다 만 조건(`>`·`AND`로 끝남, 닫히지 않은 따옴표·괄호)은 묻지 않고, 데이터를 바꿀 수 있는 조건(DELETE 같은 단어, 시퀀스 NEXTVAL, 부작용 있는 함수)은 입력 중에 실행하지 않습니다.
- GROUP BY, 서브쿼리 FROM, 두 번째 JOIN 등은 아직 캔버스에 반영하지 않고 안내만 보여 줍니다. 실행 결과에는 영향이 없습니다.
- 테이블 목록에 있는 테이블만 미리 볼 수 있습니다(`dual` 같은 시스템 테이블은 안내만 표시).

## 알아 둘 점

- **자동 커밋이 꺼져 있습니다.** `INSERT`·`UPDATE`·`DELETE` 후에는 헤더의 **커밋**을 눌러야 저장됩니다. **롤백**을 누르거나 연결을 끊으면 커밋하지 않은 변경은 취소됩니다.
- 결과는 한 번에 최대 1,000행까지 보여 줍니다.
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
