import type { Relation } from './api'

export type Groups = { groups: string[][]; alone: string[] }

/** 관계로 이어진 테이블 묶음(방향 무시). 큰 묶음부터, 묶음 안은 이름순. */
export function connectedGroups(tables: string[], relations: Relation[]): Groups {
  const known = new Set(tables)
  const links = new Map<string, Set<string>>()
  for (const t of tables) links.set(t, new Set())
  for (const r of relations) {
    const a = r.from.table
    const b = r.to.table
    if (!known.has(a) || !known.has(b) || a === b) continue
    links.get(a)!.add(b)
    links.get(b)!.add(a)
  }
  const seen = new Set<string>()
  const groups: string[][] = []
  const alone: string[] = []
  for (const start of [...tables].sort()) {
    if (seen.has(start)) continue
    const group: string[] = []
    const queue = [start]
    seen.add(start)
    while (queue.length) {
      const t = queue.shift()!
      group.push(t)
      for (const n of links.get(t) ?? []) {
        if (!seen.has(n)) {
          seen.add(n)
          queue.push(n)
        }
      }
    }
    group.sort()
    if (group.length > 1) groups.push(group)
    else alone.push(start)
  }
  groups.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]))
  return { groups, alone }
}

/** 테이블이 속한 묶음. 연결이 없으면 자기 자신만. */
export function groupOf(table: string | null, g: Groups): string[] {
  if (!table) return []
  return g.groups.find((group) => group.includes(table)) ?? [table]
}
