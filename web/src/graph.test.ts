import { describe, expect, it } from 'vitest'
import type { Relation } from './api'
import { connectedGroups, groupOf } from './graph'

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
