package dev.sqlvisual.engine;

import java.util.List;

/**
 * 실제로 실행해 본 뒤 되돌린 결과(되돌리며 미리보기).
 * updateCount: 바뀐 행 수(드라이버가 알려 준 것, 없으면 null), output: DBMS_OUTPUT 출력.
 * tables: 지켜본 테이블마다 늘어난 행과 줄어든 행. 바뀐 행은 줄어든 행(이전)과 늘어난 행(이후)으로 보인다.
 */
public record Rehearsal(Integer updateCount, List<String> output, List<TableChange> tables) {

    /**
     * added·removed: 앞쪽 몇 행, addedCount·removedCount: 전체 수.
     * exact가 false면 테이블이 커서 행을 비교하지 않고 전체 행 수(beforeTotal·afterTotal)만 비교했다.
     */
    public record TableChange(String table, List<String> columns, List<List<Object>> added, List<List<Object>> removed,
                              long addedCount, long removedCount, long beforeTotal, long afterTotal, boolean exact) {
    }
}
