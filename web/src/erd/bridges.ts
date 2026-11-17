export type Point = { x: number; y: number }

const HOP_R = 5

type Seg = { a: Point; b: Point; horizontal: boolean }

function segments(points: Point[]): Seg[] {
  const out: Seg[] = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    if (a.x === b.x && a.y === b.y) continue
    out.push({ a, b, horizontal: a.y === b.y })
  }
  return out
}

const between = (v: number, p: number, q: number) => v > Math.min(p, q) && v < Math.max(p, q)

/** 가로 선과 세로 선이 양쪽 모두의 안쪽에서 만나면 그 점. 끝점끼리 닿는 건 교차가 아니다. */
function cross(s: Seg, t: Seg): Point | null {
  if (s.horizontal === t.horizontal) return null
  const h = s.horizontal ? s : t
  const v = s.horizontal ? t : s
  const x = v.a.x
  const y = h.a.y
  return between(x, h.a.x, h.b.x) && between(y, v.a.y, v.b.y) ? { x, y } : null
}

/** 나중에 그리는 선이 먼저 그린 선을 넘어가는 자리(다리를 놓을 곳). */
export function findHops(edges: Point[][]): Point[][] {
  const segs = edges.map(segments)
  return segs.map((mine, i) => {
    const hops: Point[] = []
    for (let j = 0; j < i; j++)
      for (const s of mine) for (const t of segs[j]) {
        const p = cross(s, t)
        if (p) hops.push(p)
      }
    return hops
  })
}

export function crossings(edges: Point[][]): number {
  return findHops(edges).reduce((n, h) => n + h.length, 0)
}

/** 같은 줄 위를 겹쳐 달리는 선 쌍의 수. 같은 컬럼에서 나가는 선끼리 몸통을 함께 쓰는 건 셈하지 않는다. */
export function overlaps(edges: Point[][], ports: string[]): number {
  const segs = edges.map(segments)
  let n = 0
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) {
      if (ports[i] === ports[j]) continue
      const hit = segs[i].some((s) =>
        segs[j].some((t) => {
          if (s.horizontal !== t.horizontal) return false
          if (s.horizontal) {
            if (s.a.y !== t.a.y) return false
            const lo = Math.max(Math.min(s.a.x, s.b.x), Math.min(t.a.x, t.b.x))
            const hi = Math.min(Math.max(s.a.x, s.b.x), Math.max(t.a.x, t.b.x))
            return hi - lo > 0.5
          }
          if (s.a.x !== t.a.x) return false
          const lo = Math.max(Math.min(s.a.y, s.b.y), Math.min(t.a.y, t.b.y))
          const hi = Math.min(Math.max(s.a.y, s.b.y), Math.max(t.a.y, t.b.y))
          return hi - lo > 0.5
        }),
      )
      if (hit) n++
    }
  return n
}

const num = (v: number) => String(Math.round(v * 100) / 100)

/** 직각 선을 그리고, 다리 자리마다 작은 반원으로 넘어간다. */
export function roundedPath(points: Point[], hops: Point[]): string {
  if (points.length === 0) return ''
  let d = `M ${num(points[0].x)} ${num(points[0].y)}`
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const horizontal = a.y === b.y
    const dir = horizontal ? Math.sign(b.x - a.x) : Math.sign(b.y - a.y)
    const on = hops
      .filter((h) => (horizontal ? h.y === a.y && between(h.x, a.x, b.x) : h.x === a.x && between(h.y, a.y, b.y)))
      .sort((p, q) => (horizontal ? (p.x - q.x) * dir : (p.y - q.y) * dir))
    for (const h of on) {
      const sweep = dir > 0 ? 1 : 0
      if (horizontal) {
        d += ` L ${num(h.x - HOP_R * dir)} ${num(h.y)} A ${HOP_R} ${HOP_R} 0 0 ${sweep} ${num(h.x + HOP_R * dir)} ${num(h.y)}`
      } else {
        d += ` L ${num(h.x)} ${num(h.y - HOP_R * dir)} A ${HOP_R} ${HOP_R} 0 0 ${sweep} ${num(h.x)} ${num(h.y + HOP_R * dir)}`
      }
    }
    d += ` L ${num(b.x)} ${num(b.y)}`
  }
  return d
}

function lastDir(a: Point, b: Point): Point {
  return { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) }
}

/** 자식(여러 행) 쪽 끝의 까마귀발. */
export function crowFoot(points: Point[]): string {
  const end = points[points.length - 1]
  const d = lastDir(points[points.length - 2], end)
  const bx = end.x - d.x * 10
  const by = end.y - d.y * 10
  const px = d.y !== 0 ? 5 : 0
  const py = d.x !== 0 ? 5 : 0
  return [
    `M ${num(bx)} ${num(by)} L ${num(end.x - px)} ${num(end.y - py)}`,
    `M ${num(bx)} ${num(by)} L ${num(end.x)} ${num(end.y)}`,
    `M ${num(bx)} ${num(by)} L ${num(end.x + px)} ${num(end.y + py)}`,
  ].join(' ')
}

/** 부모(하나) 쪽 끝의 짧은 막대. */
export function oneBar(points: Point[]): string {
  const s = points[0]
  const d = lastDir(s, points[1])
  const cx = s.x + d.x * 8
  const cy = s.y + d.y * 8
  return d.x !== 0
    ? `M ${num(cx)} ${num(cy - 5)} L ${num(cx)} ${num(cy + 5)}`
    : `M ${num(cx - 5)} ${num(cy)} L ${num(cx + 5)} ${num(cy)}`
}
