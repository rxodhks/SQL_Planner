import { describe, expect, it } from 'vitest'
import { viewFor } from './viewport'

const layout = { width: 1000, height: 400 }

describe('viewFor', () => {
  it('a diagram that fits is shown whole and centred at up to 1x', () => {
    expect(viewFor({ width: 200, height: 100 }, 400, 300, null)).toEqual({ x: 100, y: 100, zoom: 1 })
  })

  it('shrinks to fit when that keeps the text readable', () => {
    const v = viewFor({ width: 500, height: 200 }, 416, 300, null)
    expect(v.zoom).toBeCloseTo(0.8)
  })

  it('never shrinks below the readable zoom; it starts at the top left instead', () => {
    const v = viewFor(layout, 264, 320, null)
    expect(v.zoom).toBe(0.7)
    expect(v.x).toBe(8)
    expect(v.y).toBe(8)
  })

  it('when it does not fit, the focused table is brought into the middle', () => {
    const v = viewFor(layout, 264, 320, { x: 600, y: 200, w: 176, h: 60 })
    expect(v.zoom).toBe(0.7)
    expect(v.x + (600 + 88) * 0.7).toBeCloseTo(132)
    expect(v.y + (200 + 30) * 0.7).toBeCloseTo(160)
  })
})
