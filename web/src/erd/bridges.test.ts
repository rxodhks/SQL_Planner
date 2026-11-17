import { describe, expect, it } from 'vitest'
import { crowFoot, crossings, findHops, oneBar, overlaps, roundedPath } from './bridges'

describe('findHops', () => {
  it('a later edge bridges over an earlier vertical segment it crosses', () => {
    const vertical = [{ x: 50, y: 0 }, { x: 50, y: 100 }]
    const horizontal = [{ x: 0, y: 40 }, { x: 100, y: 40 }]
    expect(findHops([vertical, horizontal])).toEqual([[], [{ x: 50, y: 40 }]])
  })

  it('also bridges when the later edge is vertical and the earlier one horizontal', () => {
    const horizontal = [{ x: 0, y: 40 }, { x: 100, y: 40 }]
    const vertical = [{ x: 50, y: 0 }, { x: 50, y: 100 }]
    expect(findHops([horizontal, vertical])).toEqual([[], [{ x: 50, y: 40 }]])
  })

  it('touching at an end point is not a crossing', () => {
    const a = [{ x: 50, y: 0 }, { x: 50, y: 40 }]
    const b = [{ x: 0, y: 40 }, { x: 100, y: 40 }]
    expect(findHops([a, b])).toEqual([[], []])
    expect(crossings([a, b])).toBe(0)
  })

  it('counts every crossing once', () => {
    const v1 = [{ x: 30, y: 0 }, { x: 30, y: 100 }]
    const v2 = [{ x: 60, y: 0 }, { x: 60, y: 100 }]
    const h = [{ x: 0, y: 50 }, { x: 100, y: 50 }]
    expect(crossings([v1, v2, h])).toBe(2)
  })
})

describe('overlaps', () => {
  it('finds two edges running along the same line', () => {
    const a = [{ x: 0, y: 10 }, { x: 100, y: 10 }]
    const b = [{ x: 50, y: 10 }, { x: 150, y: 10 }]
    expect(overlaps([a, b], ['p', 'q'])).toBe(1)
  })

  it('edges leaving the same port may share their trunk', () => {
    const a = [{ x: 0, y: 10 }, { x: 100, y: 10 }]
    const b = [{ x: 0, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 80 }]
    expect(overlaps([a, b], ['p', 'p'])).toBe(0)
  })

  it('parallel lines apart do not overlap', () => {
    expect(overlaps([[{ x: 0, y: 10 }, { x: 100, y: 10 }], [{ x: 0, y: 14 }, { x: 100, y: 14 }]], ['p', 'q'])).toBe(0)
  })
})

describe('roundedPath', () => {
  it('draws straight polylines and a small arc at each hop', () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], [])).toBe('M 0 0 L 100 0')
    expect(roundedPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 50, y: 0 }])).toBe('M 0 0 L 45 0 A 5 5 0 0 1 55 0 L 100 0')
  })

  it('hops on a right-to-left segment arc the other way round', () => {
    expect(roundedPath([{ x: 100, y: 0 }, { x: 0, y: 0 }], [{ x: 50, y: 0 }])).toBe('M 100 0 L 55 0 A 5 5 0 0 0 45 0 L 0 0')
  })

  it('hops on vertical segments too', () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 100 }], [{ x: 0, y: 50 }])).toBe('M 0 0 L 0 45 A 5 5 0 0 1 0 55 L 0 100')
  })
})

describe('crowFoot', () => {
  it('fans out toward the table the line enters', () => {
    // 왼쪽에서 들어와 x=100에서 끝나는 선: 발가락은 x=100에서 벌어진다.
    expect(crowFoot([{ x: 0, y: 20 }, { x: 100, y: 20 }])).toBe('M 90 20 L 100 15 M 90 20 L 100 20 M 90 20 L 100 25')
  })

  it('works for a line entering from the right', () => {
    expect(crowFoot([{ x: 200, y: 20 }, { x: 100, y: 20 }])).toBe('M 110 20 L 100 15 M 110 20 L 100 20 M 110 20 L 100 25')
  })
})

describe('oneBar', () => {
  it('draws a short bar across the line next to the parent table', () => {
    expect(oneBar([{ x: 100, y: 20 }, { x: 200, y: 20 }])).toBe('M 108 15 L 108 25')
  })
})
