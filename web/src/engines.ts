import type { EngineKind } from './api'

export const ENGINES: { kind: EngineKind; label: string; hint: string }[] = [
  { kind: 'H2', label: '내장 H2 · 오라클식', hint: '설치 없이 바로 사용, 오라클 문법 대부분 지원' },
  { kind: 'DUCKDB', label: '내장 DuckDB · 분석용', hint: '큰 데이터와 분석 함수, PostgreSQL 계열 문법' },
  { kind: 'ORACLE', label: '오라클', hint: '실제 오라클 DB에 접속' },
]
