import { describe, expect, it } from 'vitest'
import type { Relation } from './api'
import { joinSql } from './sqlBuilders'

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
