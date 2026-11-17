import { describe, expect, it } from 'vitest'
import type { Relation } from './api'
import { connectedGroups, groupOf, scopeOf } from './graph'

const rel = (from: string, to: string): Relation => {
  const [ft, fc] = from.split('.')
  const [tt, tc] = to.split('.')
  return { id: `${from}->${to}`, from: { table: ft, column: fc }, to: { table: tt, column: tc }, kind: 'INFERRED', matchRate: 1 }
}

describe('connectedGroups', () => {
  it('joins tables connected directly or through others', () => {
    const tables = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
    const { groups, alone } = connectedGroups(tables, [rel('A.x', 'B.y'), rel('C.z', 'B.y'), rel('E.k', 'F.k')])
    expect(groups).toEqual([
      ['A', 'B', 'C'],
      ['E', 'F'],
    ])
    expect(alone).toEqual(['D', 'G'])
  })

  it('ignores relations to tables that are not in the list', () => {
    const { groups, alone } = connectedGroups(['A'], [rel('A.x', 'Z.y')])
    expect(groups).toEqual([])
    expect(alone).toEqual(['A'])
  })

  it('finds the group of a table', () => {
    const g = connectedGroups(['A', 'B', 'C'], [rel('A.x', 'B.y')])
    expect(groupOf('B', g)).toEqual(['A', 'B'])
    expect(groupOf('C', g)).toEqual(['C'])
    expect(groupOf(null, g)).toEqual([])
  })
})

describe('scopeOf', () => {
  const tables = ['A', 'B', 'C', 'D', 'E', 'F']
  const rels = [rel('A.x', 'B.y'), rel('C.z', 'B.y'), rel('E.k', 'F.k')]
  const g = connectedGroups(tables, rels)

  it('without a selection shows everything', () => {
    expect(scopeOf(null, tables, rels, g)).toEqual({ tables, relations: rels })
  })

  it('a selected table shows only its group and the relations inside it', () => {
    expect(scopeOf('C', tables, rels, g)).toEqual({ tables: ['A', 'B', 'C'], relations: [rels[0], rels[1]] })
    expect(scopeOf('F', tables, rels, g)).toEqual({ tables: ['E', 'F'], relations: [rels[2]] })
  })

  it('a table with no relations shows just itself', () => {
    expect(scopeOf('D', tables, rels, g)).toEqual({ tables: ['D'], relations: [] })
  })

  it('a selection that is no longer listed shows everything', () => {
    expect(scopeOf('GONE', tables, rels, g)).toEqual({ tables, relations: rels })
  })
})
