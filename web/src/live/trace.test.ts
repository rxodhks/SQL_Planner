import { describe, expect, it } from 'vitest'
import type { CellValue, TableInfo, Trace } from '../api'
import { readShape } from './queryShape'
import { traceTarget, traceView } from './trace'

const tables: TableInfo[] = [
  { name: 'ORDERS', columns: [{ name: 'ORDER_ID', type: 'NUMBER' }, { name: 'CUSTOMER_ID', type: 'VARCHAR2' }, { name: 'AMOUNT', type: 'NUMBER' }] },
  { name: 'CUSTOMERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR2' }, { name: 'CITY', type: 'VARCHAR2' }] },
]
const shapeOf = (sql: string) => readShape(sql, sql.length, tables)

describe('traceTarget', () => {
  it('SELECT에 쓴 식마다 결과 컬럼 하나씩, 조인·WHERE·ORDER BY를 그대로 묻는다', () => {
    const t = traceTarget(
      shapeOf('SELECT o.order_id, c.city FROM orders o JOIN customers c ON o.customer_id = c.customer_id WHERE o.amount >= 100 ORDER BY o.order_id'),
      ['ORDER_ID', 'CITY'],
    )
    expect(t).toEqual({
      request: {
        table: 'ORDERS',
        alias: 'o',
        joins: [{ table: 'CUSTOMERS', alias: 'c', kind: 'INNER', on: 'o.customer_id = c.customer_id' }],
        where: 'o.amount >= 100',
        columns: ['o.order_id', 'c.city'],
        order: 'o.order_id',
      },
      at: [0, 1],
      grouped: false,
    })
  })
  it('SELECT *는 DB가 펼친 컬럼마다', () => {
    const t = traceTarget(shapeOf('SELECT * FROM orders o'), ['ORDER_ID', 'CUSTOMER_ID', 'AMOUNT'])
    expect(t).toMatchObject({ request: { table: 'ORDERS', where: null, order: null }, at: [0, 1, 2] })
    expect((t as { request: { columns: string[] } }).request.columns).toHaveLength(3)
  })
  it('GROUP BY는 기준 컬럼만 묻고, 결과의 몇 번째 컬럼인지를 알려 준다(집계 컬럼은 뺀다)', () => {
    const t = traceTarget(
      shapeOf('SELECT COUNT(*) n, c.city FROM orders o JOIN customers c ON o.customer_id = c.customer_id GROUP BY c.city ORDER BY n'),
      ['N', 'CITY'],
    )
    expect(t).toMatchObject({ request: { columns: ['c.city'], order: null }, at: [1], grouped: true })
  })
  it('GROUP BY 없이 집계만 쓰면 테이블 전체가 한 그룹', () => {
    expect(traceTarget(shapeOf('SELECT COUNT(*) FROM orders'), ['COUNT(*)'])).toMatchObject({ request: { columns: [] }, at: [] })
  })
  it('GROUP BY 기준이 결과에 없으면 어느 그룹인지 알 수 없어 이유를 알린다', () => {
    const t = traceTarget(shapeOf('SELECT COUNT(*) FROM orders o GROUP BY o.customer_id'), ['COUNT(*)'])
    expect(t).toHaveProperty('reason')
    expect((t as { reason: string }).reason).toContain('GROUP BY')
  })
  it('ROLLUP·계층·PIVOT·집합 연산자·결과 컬럼 수가 맞지 않는 문장은 이유를 알린다', () => {
    for (const sql of [
      'SELECT o.customer_id, COUNT(*) FROM orders o GROUP BY ROLLUP (o.customer_id)',
      'SELECT order_id FROM orders START WITH order_id = 1 CONNECT BY PRIOR order_id = order_id',
    ]) {
      expect(traceTarget(shapeOf(sql), ['A', 'B'])).toHaveProperty('reason')
    }
    expect(traceTarget(shapeOf('SELECT order_id FROM orders UNION SELECT order_id FROM orders'), ['A'])).toHaveProperty('reason')
    expect(traceTarget(shapeOf('SELECT o.order_id FROM orders o'), ['A', 'B'])).toHaveProperty('reason')
  })
  it('SELECT가 아니거나 다 쓰지 않았으면 묻지 않는다', () => {
    expect(traceTarget(shapeOf(''), [])).toBeNull()
    expect(traceTarget(shapeOf('DELETE FROM orders'), [])).toBeNull()
    expect(traceTarget(shapeOf('SELECT o.order_id FROM orders o WHERE o.amount >'), ['ORDER_ID'])).toBeNull()
  })
})

const trace: Trace = {
  keys: 2,
  parts: [
    { name: 'ORDERS', call: 'o', columns: ['ORDER_ID', 'CUSTOMER_ID', 'AMOUNT'] },
    { name: 'CUSTOMERS', call: 'c', columns: ['CUSTOMER_ID', 'CITY'] },
  ],
  rows: [
    [1, 'Seoul', 1, 'C1', 100, 'C1', 'Seoul'],
    [3, 'Seoul', 3, 'C1', 300, 'C1', 'Seoul'],
    [4, null, 4, 'C9', 10, null, null],
  ] as CellValue[][],
  truncated: false,
}

describe('traceView', () => {
  it('결과 컬럼 값이 같은 줄만 골라 테이블마다 출처 행을 낸다', () => {
    const v = traceView(trace, [0, 1], [3, 'Seoul'])
    expect(v.matches).toBe(1)
    expect(v.parts[0]).toMatchObject({ name: 'ORDERS', call: 'o', rows: [[3, 'C1', 300]], padded: 0, more: 0 })
    expect(v.parts[1]).toMatchObject({ rows: [['C1', 'Seoul']], padded: 0 })
  })
  it('그룹은 기준 컬럼 값이 같은 줄이 모두 해당하고, 같은 출처 행은 한 번만 보인다', () => {
    const grouped: Trace = {
      keys: 1,
      parts: trace.parts,
      rows: [
        ['Seoul', 1, 'C1', 100, 'C1', 'Seoul'],
        ['Seoul', 3, 'C1', 300, 'C1', 'Seoul'],
        ['Busan', 2, 'C2', 200, 'C2', 'Busan'],
      ] as CellValue[][],
      truncated: false,
    }
    // 결과는 [COUNT(*), CITY]: 기준 컬럼 CITY는 결과의 1번 컬럼
    const v = traceView(grouped, [1], [2, 'Seoul'])
    expect(v.matches).toBe(2)
    expect(v.parts[0].rows).toEqual([[1, 'C1', 100], [3, 'C1', 300]])
    expect(v.parts[1].rows).toEqual([['C1', 'Seoul']])
  })
  it('짝이 없어 NULL로 채워진 쪽은 행으로 세지 않고 padded로 알린다', () => {
    const v = traceView(trace, [0, 1], [4, null])
    expect(v.matches).toBe(1)
    expect(v.parts[0].rows).toEqual([[4, 'C9', 10]])
    expect(v.parts[1]).toMatchObject({ rows: [], padded: 1 })
  })
  it('NULL은 NULL끼리만 같고, 숫자와 글자는 쓴 모양이 달라도 값이 같으면 같다', () => {
    expect(traceView(trace, [0, 1], ['4', null]).matches).toBe(1)
    expect(traceView(trace, [0, 1], [4, 'null']).matches).toBe(0)
    expect(traceView(trace, [0, 1], [4, '']).matches).toBe(0)
  })
  it('기준이 없으면(전체가 한 그룹) 모든 줄이 해당한다', () => {
    expect(traceView(trace, [], []).matches).toBe(3)
  })
  it('테이블마다 보여 주는 행은 10개까지, 나머지는 more', () => {
    const many: Trace = {
      keys: 0,
      parts: [{ name: 'T', call: 'T', columns: ['N'] }],
      rows: Array.from({ length: 13 }, (_, i) => [i] as CellValue[]),
      truncated: true,
    }
    const v = traceView(many, [], [])
    expect(v.parts[0].rows).toHaveLength(10)
    expect(v.parts[0].more).toBe(3)
    expect(v.matches).toBe(13)
    expect(v.truncated).toBe(true)
  })
})
