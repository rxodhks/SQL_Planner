package dev.sqlvisual.engine;

import java.util.List;

/**
 * 실행 계획(실행하지 않고 DB가 세운 계획). nodes는 위에서 아래로 나무를 펼친 순서.
 * text: DB가 준 계획 원문(있으면). costs·estimates: 비용·예상 행 수를 DB가 알려 주는지.
 */
public record Plan(List<PlanNode> nodes, String text, boolean costs, boolean estimates) {
}
