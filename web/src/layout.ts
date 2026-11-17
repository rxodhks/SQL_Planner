import type { Relation } from './api'
import type { Groups } from './graph'

export const NODE_W = 132
export const NODE_H = 32
const GAP_X = 28
const GAP_Y = 52
const GROUP_GAP = 72
const ALONE_PER_ROW = 3

/**
 * 묶음마다 연결이 가장 많은 테이블에서 시작해 거리별로 한 줄씩 놓는다.
 * 묶음은 위에서 아래로, 연결 없는 테이블은 맨 아래에 격자로.
 */
export function layoutTables(tables: string[], relations: Relation[], g: Groups): Record<string, { x: number; y: number }> {
  const known = new Set(tables)
  const links = new Map<string, Set<string>>()
  for (const t of tables) links.set(t, new Set())
  for (const r of relations) {
    if (!known.has(r.from.table) || !known.has(r.to.table) || r.from.table === r.to.table) continue
    links.get(r.from.table)!.add(r.to.table)
    links.get(r.to.table)!.add(r.from.table)
  }
  const pos: Record<string, { x: number; y: number }> = {}
  let top = 0
  for (const group of g.groups) {
    const root = [...group].sort((a, b) => links.get(b)!.size - links.get(a)!.size || a.localeCompare(b))[0]
    const level = new Map<string, number>([[root, 0]])
    const queue = [root]
    while (queue.length) {
      const t = queue.shift()!
      for (const n of [...links.get(t)!].sort()) {
        if (!level.has(n)) {
          level.set(n, level.get(t)! + 1)
          queue.push(n)
        }
      }
    }
    const rows: string[][] = []
    for (const [t, l] of level) (rows[l] ??= []).push(t)
    rows.forEach((row, r) => {
      const width = row.length * NODE_W + (row.length - 1) * GAP_X
      row.forEach((t, i) => {
        pos[t] = { x: -width / 2 + i * (NODE_W + GAP_X), y: top + r * (NODE_H + GAP_Y) }
      })
    })
    top += rows.length * (NODE_H + GAP_Y) - GAP_Y + GROUP_GAP
  }
  const perRow = Math.min(ALONE_PER_ROW, Math.max(1, g.alone.length))
  const width = perRow * NODE_W + (perRow - 1) * GAP_X
  g.alone.forEach((t, i) => {
    const r = Math.floor(i / perRow)
    const c = i % perRow
    pos[t] = { x: -width / 2 + c * (NODE_W + GAP_X), y: top + r * (NODE_H + GAP_X) }
  })
  return pos
}
