import type { DiagnoseRequest } from '../api'
import { joinReady, type QueryShape } from './queryShape'
import { fromItem } from './useSamples'

/**
 * WHERE 조건을 맨 바깥 AND로 나눈다. 괄호·문자열·따옴표 이름·주석 속 AND와 BETWEEN … AND의 AND는 나누지 않는다.
 * 맨 바깥에 OR가 있으면 AND로 나누면 뜻이 바뀌므로 통째로 하나다.
 */
export function splitAnd(text: string): string[] {
  const cuts: [number, number][] = []
  let depth = 0
  let between = false
  let i = 0
  const word = /[A-Za-z0-9_$#가-힣]/
  while (i < text.length) {
    const c = text[i]
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1)
      i = close < 0 ? text.length : close + 1
    } else if (c === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl + 1
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      i = close < 0 ? text.length : close + 2
    } else if (c === '(') {
      depth++
      i++
    } else if (c === ')') {
      depth--
      i++
    } else if (word.test(c)) {
      let j = i
      while (j < text.length && word.test(text[j])) j++
      const w = text.slice(i, j).toUpperCase()
      if (depth === 0) {
        if (w === 'OR') return [text.trim()]
        if (w === 'BETWEEN') between = true
        else if (w === 'AND') {
          if (between) between = false
          else cuts.push([i, j])
        }
      }
      i = j
    } else i++
  }
  const parts: string[] = []
  let start = 0
  for (const [from, to] of cuts) {
    parts.push(text.slice(start, from).trim())
    start = to
  }
  parts.push(text.slice(start).trim())
  return parts.filter((p) => p.length > 0)
}

/**
 * 결과가 0행일 때 어디서 빠졌는지 물을 요청. 다 쓴 SELECT이고 FROM·JOIN·WHERE를 모두 알 때만.
 * 계층 쿼리(WHERE가 계층을 만든 뒤에 걸린다)와 오라클 (+) 조인(조건이 WHERE에 섞여 있다)은 묻지 않는다.
 */
export function diagnoseRequest(shape: QueryShape): DiagnoseRequest | null {
  if (shape.state !== 'select') return null
  if (!shape.result || !shape.result.complete || shape.result.blocked) return null
  if (shape.base.kind !== 'table' || shape.hierarchy) return null
  const joins = [...shape.prior, ...(shape.join ? [shape.join] : [])]
  if (!joins.every(joinReady) || joins.some((j) => j.how === 'PLUS')) return null
  const where = shape.where
  if (where && (!where.complete || where.blocked)) return null
  return {
    ...(shape.with ? { with: shape.with } : {}),
    table: shape.base.table.name,
    ...(shape.base.subquery ? { subquery: shape.base.subquery } : {}),
    alias: shape.baseCall,
    joins: joins.map(fromItem),
    conditions: where ? splitAnd(where.text) : [],
  }
}
