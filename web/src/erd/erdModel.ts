import type { Relation, TableInfo } from '../api'

export const ERD_W = 176
export const ERD_HEAD_H = 26
export const ERD_ROW_H = 20
export const ERD_MORE_H = 20

export type ErdColumn = { name: string; type: string; key: boolean; fk: boolean }
export type ErdTable = { name: string; shown: ErdColumn[]; hidden: number; expanded: boolean; height: number }

/**
 * ERD 상자에 넣을 컬럼. 접힌 상자는 관계에 쓰인 컬럼만, 펼친 상자는 전부 보여 준다.
 * 참조되는 컬럼은 키, 참조하는 컬럼은 FK로 표시한다.
 */
export function buildErdTables(tables: TableInfo[], relations: Relation[], expanded: Set<string>): ErdTable[] {
  const known = new Set(tables.map((t) => t.name))
  const keys = new Set<string>()
  const fks = new Set<string>()
  for (const r of relations) {
    if (!known.has(r.from.table) || !known.has(r.to.table) || r.from.table === r.to.table) continue
    fks.add(`${r.from.table}.${r.from.column}`)
    keys.add(`${r.to.table}.${r.to.column}`)
  }
  return tables.map((t) => {
    const all = t.columns.map((c) => ({
      name: c.name,
      type: c.type,
      key: keys.has(`${t.name}.${c.name}`),
      fk: fks.has(`${t.name}.${c.name}`),
    }))
    const open = expanded.has(t.name)
    const shown = open ? all : all.filter((c) => c.key || c.fk)
    const hidden = all.length - shown.length
    const toggle = open ? all.some((c) => !c.key && !c.fk) : hidden > 0
    return {
      name: t.name,
      shown,
      hidden,
      expanded: open,
      height: ERD_HEAD_H + shown.length * ERD_ROW_H + (toggle ? ERD_MORE_H : 0),
    }
  })
}

/** 상자 위쪽에서 컬럼 줄 가운데까지의 거리. 보이지 않는 컬럼이면 null. */
export function rowCenter(t: ErdTable, column: string): number | null {
  const i = t.shown.findIndex((c) => c.name === column)
  return i < 0 ? null : ERD_HEAD_H + i * ERD_ROW_H + ERD_ROW_H / 2
}
