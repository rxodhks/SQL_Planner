# SQL Planner

쿼리를 쓰는 동안 테이블이 그 쿼리에 맞게 바로 변하는 SQL 프로그램입니다. 지금은 1단계(오라클 연결과 쿼리 실행)까지 만들어져 있습니다.

- 설계서: `docs/superpowers/specs/2026-11-16-sql-visual-tool-design.md`
- 1단계 제작 계획: `docs/superpowers/plans/2026-11-16-stage1-connect-execute.md`

## 구조

```
web/     React 화면 (Vite)            http://localhost:5173
server/  Java Spring Boot 서버        http://localhost:8080
         └ 오라클 DB (JDBC)
```

화면은 `/api`로 시작하는 요청을 서버로 넘깁니다. 서버는 오라클과 연결 하나를 유지합니다.

## 필요한 것

- JDK 21
- Node.js 22 이상
- 실행 중인 오라클 DB와 접속 가능한 계정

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

헤더의 **연결** 버튼을 누르고 접속 정보를 입력합니다.

| 항목 | 예시 |
|---|---|
| 호스트 | `localhost` |
| 포트 | `1521` |
| 서비스 이름 | `XE` (설치에 따라 `XEPDB1`, `ORCL` 등) |
| 사용자 이름 / 비밀번호 | 본인 계정 |

연결되면 SQL을 입력하고 **실행** 또는 `Ctrl+Enter`를 누릅니다. 일부를 선택하고 실행하면 선택한 부분만 실행됩니다.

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
