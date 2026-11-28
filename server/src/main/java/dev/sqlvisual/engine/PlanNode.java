package dev.sqlvisual.engine;

/**
 * 실행 계획의 한 단계. parent는 위 단계의 id(맨 위는 null), depth는 나무의 깊이.
 * rows·cost는 DB가 어림한 값(알려 주지 않는 DB는 null). access는 테이블을 읽는 방법: FULL(전체 읽기)·INDEX(인덱스)·null.
 */
public record PlanNode(int id, Integer parent, int depth, String operation, String object, String detail, Long rows, Long cost,
                       String access) {
}
