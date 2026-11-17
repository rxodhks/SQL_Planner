import { describe, expect, it } from 'vitest'
import type { Relation, TableInfo } from '../api'
import { buildErdTables, ERD_HEAD_H, ERD_MORE_H, ERD_ROW_H, rowCenter } from './erdModel'

const tables: TableInfo[] = [
  {
    name: 'ORDERS',
    columns: [
      { name: 'ORDER_ID', type: 'NUMBER' },
      { name: 'STATUS', type: 'VARCHAR2(10)' },
      { name: 'CUSTOMER_ID', type: 'NUMBER' },
    ],
  },
  { name: 'CUSTOMERS', columns: [{ name: 'CUSTOMER_ID', type: 'NUMBER' }, { name: 'NAME', type: 'VARCHAR2(20)' }] },
  { name: 'HOLIDAYS', columns: [{ name: 'DAY', type: 'DATE' }] },
]
const rel = (from: string, to: string): Relation => {
  const [ft, fc] = from.split('.')
  const [tt, tc] = to.split('.')
  return { id: `${from}->${to}`, from: { table: ft, column: fc }, to: { table: tt, column: tc }, kind: 'DECLARED', matchRate: null }
}
const relations = [rel('ORDERS.CUSTOMER_ID', 'CUSTOMERS.CUSTOMER_ID')]

describe('buildErdTables', () => {
  it('shows only related columns in table order, marks key and FK, and counts the rest', () => {
    const [orders, customers, holidays] = buildErdTables(tables, relations, new Set())
    expect(orders.shown).toEqual([{ name: 'CUSTOMER_ID', type: 'NUMBER', key: false, fk: true }])
    expect(orders.hidden).toBe(2)
    expect(customers.shown).toEqual([{ name: 'CUSTOMER_ID', type: 'NUMBER', key: true, fk: false }])
    expect(customers.hidden).toBe(1)
    expect(holidays.shown).toEqual([])
    expect(holidays.hidden).toBe(1)
    expect(orders.height).toBe(ERD_HEAD_H + ERD_ROW_H + ERD_MORE_H)
  })

  it('expanded tables show every column and keep the toggle row to fold back', () => {
    const [orders] = buildErdTables(tables, relations, new Set(['ORDERS']))
    expect(orders.shown.map((c) => c.name)).toEqual(['ORDER_ID', 'STATUS', 'CUSTOMER_ID'])
    expect(orders.shown[2].fk).toBe(true)
    expect(orders.hidden).toBe(0)
    expect(orders.expanded).toBe(true)
    expect(orders.height).toBe(ERD_HEAD_H + 3 * ERD_ROW_H + ERD_MORE_H)
  })

  it('a table whose columns are all related has no toggle row', () => {
    const t: TableInfo[] = [{ name: 'A', columns: [{ name: 'X', type: 'NUMBER' }] }, { name: 'B', columns: [{ name: 'X', type: 'NUMBER' }] }]
    const [a] = buildErdTables(t, [rel('A.X', 'B.X')], new Set())
    expect(a.hidden).toBe(0)
    expect(a.height).toBe(ERD_HEAD_H + ERD_ROW_H)
  })

  it('ignores relations to tables that are not listed and self relations', () => {
    const [orders] = buildErdTables(tables, [rel('ORDERS.STATUS', 'GONE.X'), rel('ORDERS.ORDER_ID', 'ORDERS.CUSTOMER_ID')], new Set())
    expect(orders.shown).toEqual([])
  })

  it('rowCenter is the middle of the column row', () => {
    const [orders] = buildErdTables(tables, relations, new Set(['ORDERS']))
    expect(rowCenter(orders, 'STATUS')).toBe(ERD_HEAD_H + ERD_ROW_H + ERD_ROW_H / 2)
    expect(rowCenter(orders, 'NOPE')).toBeNull()
  })
})
