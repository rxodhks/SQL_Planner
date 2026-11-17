export const READABLE_ZOOM = 0.7
const PAD = 8

type Box = { x: number; y: number; w: number; h: number }

/**
 * 관계도를 처음 보여 줄 위치와 확대 비율.
 * 다 들어가면 가운데에 통째로(최대 1배), 글씨가 읽기 어려울 만큼 줄여야 하면 읽을 수 있는 크기로 두고
 * 고른 테이블을 가운데로(없으면 왼쪽 위부터) 보여 준다. 나머지는 끌어서 옮겨 본다.
 */
export function viewFor(layout: { width: number; height: number }, w: number, h: number, focus: Box | null) {
  if (layout.width <= 0 || layout.height <= 0) return { x: 0, y: 0, zoom: 1 }
  const zoom = Math.min(1, (w - PAD * 2) / layout.width, (h - PAD * 2) / layout.height)
  if (zoom >= READABLE_ZOOM) return { x: (w - layout.width * zoom) / 2, y: (h - layout.height * zoom) / 2, zoom }
  const z = READABLE_ZOOM
  if (!focus) return { x: PAD, y: PAD, zoom: z }
  return { x: w / 2 - (focus.x + focus.w / 2) * z, y: h / 2 - (focus.y + focus.h / 2) * z, zoom: z }
}
