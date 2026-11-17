import { describe, expect, it } from 'vitest'
import type { Relation } from './api'
import { joinSql, onExample } from './sqlBuilders'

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
