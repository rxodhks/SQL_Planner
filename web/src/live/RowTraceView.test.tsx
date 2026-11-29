import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import RowTraceView from './RowTraceView'
import type { TraceView } from './trace'

const view = (over: Partial<TraceView> = {}): TraceView => ({
  matches: 1,
  truncated: false,
  parts: [
    { name: 'ORDERS', call: 'o', columns: ['ORDER_ID', 'AMOUNT'], rows: [[3, 300]], more: 0, padded: 0 },
    { name: 'CUSTOMERS', call: 'c', columns: ['CUSTOMER_ID', 'CITY'], rows: [['C1', 'Seoul']], more: 0, padded: 0 },
  ],
  ...over,
})
const region = () => screen.getByRole('region', { name: '행 추적' })

describe('RowTraceView', () => {
  it('눌린 행이 몇 번째인지와, 테이블마다 출처 행을 표로 보여 준다', () => {
    render(<RowTraceView index={2} grouped={false} load={{ status: 'ready', data: view() }} />)
    expect(region().textContent).toContain('결과 3번째 행')
    const orders = within(screen.getByRole('table', { name: 'ORDERS 출처 행' }))
    expect(orders.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['ORDER_ID', 'AMOUNT'])
    expect(orders.getAllByRole('cell').map((c) => c.textContent)).toEqual(['3', '300'])
    expect(within(screen.getByRole('table', { name: 'CUSTOMERS 출처 행' })).getAllByRole('cell').map((c) => c.textContent)).toEqual(['C1', 'Seoul'])
  })
  it('별칭이 있으면 테이블 이름 옆에 보여 준다', () => {
    render(<RowTraceView index={0} grouped={false} load={{ status: 'ready', data: view() }} />)
    expect(region().textContent).toContain('ORDERS o')
    expect(region().textContent).toContain('CUSTOMERS c')
  })
  it('바깥 조인에서 짝이 없는 쪽은 표 대신 NULL로 채워졌다고 알린다', () => {
    const v = view({ parts: [view().parts[0], { name: 'CUSTOMERS', call: 'c', columns: ['CUSTOMER_ID', 'CITY'], rows: [], more: 0, padded: 1 }] })
    render(<RowTraceView index={0} grouped={false} load={{ status: 'ready', data: v }} />)
    expect(screen.queryByRole('table', { name: 'CUSTOMERS 출처 행' })).toBeNull()
    expect(region().textContent).toContain('짝이 없어 NULL로 채워진 행입니다')
  })
  it('그룹이면 그룹을 이룬 행이 몇 줄인지와 못 보여 준 행 수를 알린다', () => {
    const v = view({ matches: 14, parts: [{ ...view().parts[0], rows: [[1, 100], [3, 300]], more: 12 }, view().parts[1]] })
    render(<RowTraceView index={0} grouped load={{ status: 'ready', data: v }} />)
    expect(region().textContent).toContain('이 그룹을 이룬 14줄')
    expect(region().textContent).toContain('외 12행')
  })
  it('찾지 못하면 이유를 알리고, 앞쪽만 읽었다면 그 말도 한다', () => {
    render(<RowTraceView index={0} grouped={false} load={{ status: 'ready', data: view({ matches: 0, truncated: true, parts: [] }) }} />)
    expect(region().textContent).toContain('이 행에 해당하는 줄을 찾지 못했습니다')
    expect(region().textContent).toContain('앞쪽 500줄만')
  })
  it('읽는 중과 오류', () => {
    const { rerender } = render(<RowTraceView index={0} grouped={false} load={{ status: 'loading' }} />)
    expect(region().textContent).toContain('찾는 중')
    rerender(<RowTraceView index={0} grouped={false} load={{ status: 'error', error: 'ORA-00904' }} />)
    expect(region().textContent).toContain('찾지 못했습니다: ORA-00904')
  })
})
