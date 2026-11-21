import { describe, expect, it } from 'vitest'
import { readShape } from './queryShape'
import type { TableInfo } from '../api'

/** 정상적인 SQL이면 어떤 문법이든 "아직 …하지 않습니다" 같은 미완성 안내 없이 테이블이 바뀌어야 한다. */
const UNFINISHED = /아직\s*(시각화|미리|계산|보여|확인할 수)|미완성/

const T = (name: string, columns: string[]): TableInfo => ({ name, columns: columns.map((c) => ({ name: c, type: 'VARCHAR', nullable: true })) }) as unknown as TableInfo
const tables = [T('ORDERS', ['ORDER_ID', 'CUSTOMER_ID', 'AMOUNT', 'STATUS']), T('CUSTOMERS', ['CUSTOMER_ID', 'NAME', 'CITY'])]

const VALID = [
  'SELECT LEVEL, o.order_id FROM orders o START WITH o.order_id = 1 CONNECT BY PRIOR o.order_id = o.customer_id',
  'SELECT o.order_id FROM orders o, customers c WHERE o.customer_id = c.customer_id(+)',
  'SELECT COUNT(*) FROM orders HAVING COUNT(*) > 1',
  'SELECT DISTINCT status, COUNT(*) FROM orders GROUP BY status',
  'SELECT status, COUNT(*) FROM orders GROUP BY status FETCH FIRST 2 ROWS ONLY',
  'SELECT DISTINCT status FROM orders FETCH FIRST 2 ROWS ONLY',
  'SELECT * FROM orders WHERE ROWNUM <= 3 OR amount > 10',
  'SELECT ROWNUM, order_id FROM orders',
  'SELECT * FROM orders FETCH FIRST 10 PERCENT ROWS ONLY',
  'SELECT * FROM orders ORDER BY amount FETCH FIRST 2 ROWS WITH TIES',
  'SELECT * FROM (orders)',
  'SELECT status, COUNT(*), RANK() OVER (ORDER BY COUNT(*)) FROM orders GROUP BY status',
]

describe('미완성 안내가 없다', () => {
  it('어떤 정상 SELECT도 미완성 안내 없이 최종 결과를 실행한다', () => {
    for (const sql of VALID) {
      const s = readShape(sql, sql.length, tables)
      expect(s.state, sql).toBe('select')
      if (s.state !== 'select') continue
      const texts = [s.note, s.where?.unsupported, s.output?.unsupported].filter(Boolean).join(' / ')
      expect(texts, sql).not.toMatch(UNFINISHED)
      expect(s.result?.complete, sql).toBe(true)
    }
  })

  it('틀린 순서(WHERE 뒤 JOIN)는 오류로 알려 준다', () => {
    const sql = 'SELECT * FROM orders o WHERE o.amount > 1 JOIN customers c ON c.customer_id = o.customer_id'
    const s = readShape(sql, sql.length, tables)
    expect(s.state === 'select' && s.note).toMatch(/JOIN은 WHERE보다 앞/)
  })

  it('화면 코드에 미완성 문구가 남아 있지 않다', () => {
    const sources = import.meta.glob(['../**/*.ts', '../**/*.tsx', '!../**/*.test.*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    expect(Object.keys(sources).length).toBeGreaterThan(10)
    for (const [f, raw] of Object.entries(sources)) {
      const code = raw.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n')
      expect(code, f).not.toMatch(UNFINISHED)
    }
  })
})

describe('SELECT로 시작하지 않는 조회 문장', () => {
  it('PIVOT·VALUES·FROM으로 시작하는 문장, 괄호로 감싼 SELECT도 최종 결과를 실행한다', () => {
    for (const sql of [
      'PIVOT (SELECT grp, amount FROM sales) ON grp USING SUM(amount)',
      'UNPIVOT sales ON amount INTO NAME k VALUE v',
      'VALUES (1, 2), (3, 4)',
      'FROM orders SELECT order_id',
      '(SELECT order_id FROM orders)',
    ]) {
      const s = readShape(sql, sql.length, tables)
      expect(s.state, sql).toBe('query')
      expect(s.state === 'query' && s.result, sql).toEqual({ sql, complete: true, blocked: null })
    }
  })

  it('WITH 뒤에 와도, 쓰는 중이면 기다린다', () => {
    const s = readShape('WITH t AS (SELECT 1 a FROM dual) VALUES (1)', 99, tables)
    expect(s.state === 'query' && s.with).toBe('WITH t AS (SELECT 1 a FROM dual)')
    expect(s.state === 'query' && s.result?.sql).toBe('VALUES (1)')
    for (const sql of ['VALUES (1,', 'PIVOT (SELECT grp FROM sales) ON', 'FROM orders WHERE']) {
      const r = readShape(sql, sql.length, tables)
      expect(r.state === 'query' && r.result?.complete, sql).toBe(false)
    }
  })
})
