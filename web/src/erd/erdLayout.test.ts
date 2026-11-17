import { describe, expect, it } from 'vitest'
import type { Relation, TableInfo } from '../api'
import { crossings, overlaps } from './bridges'
import { buildErdTables, rowCenter } from './erdModel'
import { layoutErd } from './erdLayout'

const rel = (from: string, to: string): Relation => {
  const [ft, fc] = from.split('.')
  const [tt, tc] = to.split('.')
  return { id: `${from}->${to}`, from: { table: ft, column: fc }, to: { table: tt, column: tc }, kind: 'DECLARED', matchRate: null }
}
const table = (name: string, ...cols: string[]): TableInfo => ({ name, columns: cols.map((c) => ({ name: c, type: 'NUMBER' })) })

async function lay(tables: TableInfo[], relations: Relation[]) {
  const erd = buildErdTables(tables, relations, new Set())
  const layout = await layoutErd(erd, relations)
  const ids = relations.map((r) => r.id).filter((id) => layout.edges[id])
  const lines = ids.map((id) => layout.edges[id])
  const ports = ids.map((id) => {
    const r = relations.find((x) => x.id === id)!
    return `${r.to.table}.${r.to.column}`
  })
  return { erd, layout, lines, ports }
}

// 쇼핑몰 같은 스키마: 이름순으로 두면 선이 서로 가로지르는 배치.
const shop = [
  table('A_ITEMS', 'ITEM_ID', 'ORDER_ID', 'PRODUCT_ID'),
  table('B_PRODUCTS', 'PRODUCT_ID', 'SELLER_ID'),
  table('C_SELLERS', 'SELLER_ID'),
  table('D_ORDERS', 'ORDER_ID', 'CUSTOMER_ID'),
  table('E_CUSTOMERS', 'CUSTOMER_ID'),
  table('F_PAYMENTS', 'PAY_ID', 'ORDER_ID'),
  table('G_REVIEWS', 'REVIEW_ID', 'ORDER_ID', 'PRODUCT_ID'),
  table('H_ALONE', 'X'),
]
const shopRels = [
  rel('A_ITEMS.ORDER_ID', 'D_ORDERS.ORDER_ID'),
  rel('A_ITEMS.PRODUCT_ID', 'B_PRODUCTS.PRODUCT_ID'),
  rel('B_PRODUCTS.SELLER_ID', 'C_SELLERS.SELLER_ID'),
  rel('D_ORDERS.CUSTOMER_ID', 'E_CUSTOMERS.CUSTOMER_ID'),
  rel('F_PAYMENTS.ORDER_ID', 'D_ORDERS.ORDER_ID'),
  rel('G_REVIEWS.ORDER_ID', 'D_ORDERS.ORDER_ID'),
  rel('G_REVIEWS.PRODUCT_ID', 'B_PRODUCTS.PRODUCT_ID'),
]

describe('layoutErd', () => {
  it('places every table without overlapping boxes', async () => {
    const { layout } = await lay(shop, shopRels)
    const boxes = Object.values(layout.nodes)
    expect(boxes).toHaveLength(shop.length)
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]
        const b = boxes[j]
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
        expect(apart).toBe(true)
      }
    expect(layout.width).toBeGreaterThan(0)
    expect(layout.height).toBeGreaterThan(0)
  })

  it('routes every line with right angles from the parent column row to the child column row', async () => {
    const { erd, layout } = await lay(shop, shopRels)
    for (const r of shopRels) {
      const pts = layout.edges[r.id]
      expect(pts.length).toBeGreaterThanOrEqual(2)
      for (let i = 1; i < pts.length; i++) expect(pts[i].x === pts[i - 1].x || pts[i].y === pts[i - 1].y).toBe(true)
      const parent = layout.nodes[r.to.table]
      const child = layout.nodes[r.from.table]
      const start = pts[0]
      const end = pts[pts.length - 1]
      expect(start.y).toBeCloseTo(parent.y + rowCenter(erd.find((t) => t.name === r.to.table)!, r.to.column)!, 0)
      expect(end.y).toBeCloseTo(child.y + rowCenter(erd.find((t) => t.name === r.from.table)!, r.from.column)!, 0)
      expect([parent.x, parent.x + parent.w].some((x) => Math.abs(x - start.x) < 1)).toBe(true)
      expect([child.x, child.x + child.w].some((x) => Math.abs(x - end.x) < 1)).toBe(true)
    }
  })

  it('a tree-shaped schema is drawn with no crossings and no lines on top of each other', async () => {
    const tree = shopRels.filter((r) => r.id !== 'G_REVIEWS.PRODUCT_ID->B_PRODUCTS.PRODUCT_ID')
    const { lines, ports } = await lay(shop, tree)
    expect(crossings(lines)).toBe(0)
    expect(overlaps(lines, ports)).toBe(0)
  })

  it('when two tables both point at the same two parents one crossing is unavoidable, and only one is made', async () => {
    // A_ITEMS와 G_REVIEWS 모두 ORDER_ID가 PRODUCT_ID보다 위 줄이라 두 선은 어떻게 놓아도 한 번 엇갈린다.
    const { lines, ports } = await lay(shop, shopRels)
    expect(crossings(lines)).toBe(1)
    expect(overlaps(lines, ports)).toBe(0)
  })

  it('lines do not run through other tables', async () => {
    const { layout } = await lay(shop, shopRels)
    for (const r of shopRels) {
      const pts = layout.edges[r.id]
      for (const [name, b] of Object.entries(layout.nodes)) {
        if (name === r.from.table || name === r.to.table) continue
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1]
          const c = pts[i]
          const inside =
            Math.max(a.x, c.x) > b.x + 1 && Math.min(a.x, c.x) < b.x + b.w - 1 && Math.max(a.y, c.y) > b.y + 1 && Math.min(a.y, c.y) < b.y + b.h - 1
          expect(inside, `${r.id} 이 ${name} 을 지나감`).toBe(false)
        }
      }
    }
  })

  it('handles cycles and many tables without throwing', async () => {
    const many = Array.from({ length: 30 }, (_, i) => table(`T${i}`, 'ID', 'REF'))
    const rels = many.map((_, i) => rel(`T${i}.REF`, `T${(i * 7 + 3) % 30}.ID`)).filter((r) => r.from.table !== r.to.table)
    const { layout, lines, ports } = await lay(many, rels)
    expect(Object.keys(layout.nodes)).toHaveLength(30)
    expect(overlaps(lines, ports)).toBe(0)
  })
})
