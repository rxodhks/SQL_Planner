import { describe, expect, it } from 'vitest'
import type { Relation } from './api'
import { joinSql, onExample, whereExample } from './sqlBuilders'

const rel = (ft: string, fc: string, tt: string, tc: string): Relation => ({
  id: `${ft}.${fc}->${tt}.${tc}`,
  from: { table: ft, column: fc },
  to: { table: tt, column: tc },
  kind: 'INFERRED',
  matchRate: 0.9,
})

describe('joinSql', () => {
  it('starts from the referencing table so unmatched rows show as NULL', () => {
    expect(joinSql(rel('ORDERS', 'CUSTOMER_ID', 'CUSTOMERS', 'CUSTOMER_ID'))).toBe(
      'SELECT *\nFROM ORDERS o\nLEFT JOIN CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID',
    )
  })

  it('keeps aliases different when tables start with the same letter', () => {
    expect(joinSql(rel('ORDER_ITEMS', 'ORDER_ID', 'ORDERS', 'ORDER_ID'))).toBe(
      'SELECT *\nFROM ORDER_ITEMS o\nLEFT JOIN ORDERS o2 ON o.ORDER_ID = o2.ORDER_ID',
    )
  })

  it('quotes names that are not plain upper-case identifiers', () => {
    expect(joinSql(rel('orders', '고객번호', '고객', '고객번호'))).toBe(
      'SELECT *\nFROM "orders" o\nLEFT JOIN 고객 t ON o.고객번호 = t.고객번호',
    )
    expect(joinSql(rel('A B', 'x', 'C', 'Y'))).toBe('SELECT *\nFROM "A B" a\nLEFT JOIN C c ON a."x" = c.Y')
  })
})

describe('onExample', () => {
  const rels = [rel('ORDERS', 'CUSTOMER_ID', 'CUSTOMERS', 'CUSTOMER_ID')]
  it('찾아 둔 관계가 있으면 별칭을 써서 조건을 만든다', () => {
    expect(onExample({ name: 'ORDERS', alias: 'o' }, { name: 'CUSTOMERS', alias: 'c' }, rels)).toBe(
      'ON o.CUSTOMER_ID = c.CUSTOMER_ID',
    )
  })
  it('방향이 반대여도 기준 테이블을 앞에 쓴다', () => {
    expect(onExample({ name: 'CUSTOMERS', alias: null }, { name: 'ORDERS', alias: 'o' }, rels)).toBe(
      'ON CUSTOMERS.CUSTOMER_ID = o.CUSTOMER_ID',
    )
  })
  it('관계가 없으면 null', () => {
    expect(onExample({ name: 'ORDERS', alias: 'o' }, { name: 'PRODUCTS', alias: 'p' }, rels)).toBeNull()
  })
})

describe('whereExample', () => {
  it('숫자 컬럼이 있으면 대표 행의 가운데 값으로 크기 비교 (id 컬럼은 뒤로)', () => {
    const sample = { columns: ['ORDER_ID', 'CUSTOMER_ID', 'AMOUNT'], rows: [[1001, 'C01', 52000], [1002, 'C02', 18000], [1003, 'C99', 74000]] }
    expect(whereExample('o', sample)).toBe('WHERE o.AMOUNT >= 52000')
  })
  it('숫자 컬럼이 없으면 첫 글자 컬럼의 값으로 같음 비교', () => {
    expect(whereExample('c', { columns: ['CUSTOMER_ID', 'NAME'], rows: [['C01', "O'Neil"]] })).toBe("WHERE c.CUSTOMER_ID = 'C01'")
  })
  it('행이 없으면 일반 예', () => {
    expect(whereExample('o', { columns: ['A'], rows: [] })).toBe('WHERE o.컬럼 = 값')
  })
})
