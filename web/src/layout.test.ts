import { describe, expect, it } from 'vitest'
import type { Relation } from './api'
import { connectedGroups } from './graph'
import { layoutTables, NODE_H, NODE_W } from './layout'

const rel = (a: string, b: string): Relation => ({
  id: `${a}.x->${b}.y`,
  from: { table: a, column: 'x' },
  to: { table: b, column: 'y' },
  kind: 'DECLARED',
  matchRate: null,
})

describe('layoutTables', () => {
  it('gives every table its own spot without overlap', () => {
    const tables = ['CUSTOMERS', 'ORDERS', 'ORDER_ITEMS', 'PRODUCTS', 'HOLIDAYS']
    const relations = [rel('ORDERS', 'CUSTOMERS'), rel('ORDER_ITEMS', 'ORDERS'), rel('ORDER_ITEMS', 'PRODUCTS')]
    const pos = layoutTables(tables, relations, connectedGroups(tables, relations))
    expect(Object.keys(pos).sort()).toEqual([...tables].sort())
    const boxes = Object.values(pos)
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const overlap =
          Math.abs(boxes[i].x - boxes[j].x) < NODE_W && Math.abs(boxes[i].y - boxes[j].y) < NODE_H
        expect(overlap).toBe(false)
      }
    }
    // 연결 없는 테이블은 묶음 아래에 놓인다.
    expect(pos.HOLIDAYS.y).toBeGreaterThan(Math.max(pos.CUSTOMERS.y, pos.ORDERS.y, pos.ORDER_ITEMS.y, pos.PRODUCTS.y))
  })
})
