import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import type { QueryResult } from '../api'
import ResultGrid from './ResultGrid'

vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), queryPage: vi.fn(), queryCount: vi.fn() }))

const rowsFrom = (start: number, n: number) => Array.from({ length: n }, (_, i) => [start + i])
const big = (over: Partial<QueryResult> = {}): QueryResult => ({
  columns: ['ID'],
  rows: rowsFrom(1, 1000),
  truncated: true,
  updateCount: null,
  elapsedMs: 120,
  pageId: 'p1',
  ...over,
})

const pager = () => screen.getByRole('navigation', { name: '결과 페이지' })
const firstNumber = () => within(screen.getByRole('table')).getAllByRole('row')[1].querySelector('td')?.textContent

beforeEach(() => {
  vi.mocked(api.queryCount).mockReset()
  vi.mocked(api.queryPage).mockReset()
})

describe('결과 페이지 나누기', () => {
  it('1,000행이 넘으면 가운데 아래에 현재·전체 페이지와 넘기는 버튼', async () => {
    vi.mocked(api.queryCount).mockResolvedValue({ total: 2500 })
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    expect(api.queryCount).toHaveBeenCalledWith('p1')
    await waitFor(() => expect(within(pager()).getByText('/ 3')).toBeInTheDocument())
    expect(within(pager()).getByRole('spinbutton', { name: '페이지 번호' })).toHaveValue(1)
    expect(within(pager()).getByRole('button', { name: '이전 페이지' })).toBeDisabled()
    expect(screen.getByText('전체 2,500행 · 0.12초')).toBeInTheDocument()
    expect(screen.queryByText('처음 1,000행만 표시합니다')).not.toBeInTheDocument()
  })

  it('다음·이전으로 넘기면 그 페이지의 행과 이어지는 행 번호', async () => {
    vi.mocked(api.queryCount).mockResolvedValue({ total: 2500 })
    vi.mocked(api.queryPage).mockResolvedValue({ columns: ['ID'], rows: rowsFrom(1001, 1000), page: 1, hasMore: true })
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    await waitFor(() => expect(within(pager()).getByText('/ 3')).toBeInTheDocument())
    await userEvent.click(within(pager()).getByRole('button', { name: '다음 페이지' }))
    expect(api.queryPage).toHaveBeenCalledWith('p1', 1)
    await waitFor(() => expect(firstNumber()).toBe('1001'))
    expect(within(pager()).getByRole('spinbutton', { name: '페이지 번호' })).toHaveValue(2)
    await userEvent.click(within(pager()).getByRole('button', { name: '이전 페이지' }))
    await waitFor(() => expect(firstNumber()).toBe('1'))
    expect(api.queryPage).toHaveBeenCalledTimes(1)
  })

  it('페이지를 넘기면 표가 맨 위부터 보임', async () => {
    vi.mocked(api.queryCount).mockResolvedValue({ total: 2500 })
    vi.mocked(api.queryPage).mockResolvedValue({ columns: ['ID'], rows: rowsFrom(1001, 1000), page: 1, hasMore: true })
    const { container } = render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    const scroller = container.querySelector('.result-scroll') as HTMLElement
    await waitFor(() => expect(within(pager()).getByText('/ 3')).toBeInTheDocument())
    scroller.scrollTop = 500
    await userEvent.click(within(pager()).getByRole('button', { name: '다음 페이지' }))
    await waitFor(() => expect(firstNumber()).toBe('1001'))
    expect(scroller.scrollTop).toBe(0)
  })

  it('페이지 번호를 입력하고 Enter로 이동, 마지막 페이지에서는 다음이 꺼짐', async () => {
    vi.mocked(api.queryCount).mockResolvedValue({ total: 2500 })
    vi.mocked(api.queryPage).mockResolvedValue({ columns: ['ID'], rows: rowsFrom(2001, 500), page: 2, hasMore: false })
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    await waitFor(() => expect(within(pager()).getByText('/ 3')).toBeInTheDocument())
    const input = within(pager()).getByRole('spinbutton', { name: '페이지 번호' })
    await userEvent.clear(input)
    await userEvent.type(input, '9{Enter}')
    expect(api.queryPage).toHaveBeenCalledWith('p1', 2)
    await waitFor(() => expect(firstNumber()).toBe('2001'))
    expect(within(pager()).getByRole('button', { name: '다음 페이지' })).toBeDisabled()
  })

  it('전체 행 수를 못 세면 ?로 두고 다음 페이지가 있는 동안 넘길 수 있음, 읽기 오류는 보여 줌', async () => {
    vi.mocked(api.queryCount).mockRejectedValue(new Error('timeout'))
    vi.mocked(api.queryPage).mockRejectedValue(new Error('결과가 바뀌었습니다. 쿼리를 다시 실행하세요'))
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    await waitFor(() => expect(within(pager()).getByText('/ ?')).toBeInTheDocument())
    expect(screen.getByText('1,000행 이상 · 0.12초')).toBeInTheDocument()
    await act(async () => {
      await userEvent.click(within(pager()).getByRole('button', { name: '다음 페이지' }))
    })
    await waitFor(() => expect(within(pager()).getByRole('alert')).toHaveTextContent('결과가 바뀌었습니다. 쿼리를 다시 실행하세요'))
    expect(firstNumber()).toBe('1')
  })

  it('1,000행 이하이거나 나눌 수 없는 결과에는 페이지 표시가 없음', () => {
    render(<ResultGrid state={{ kind: 'done', result: big({ truncated: false, pageId: null, rows: rowsFrom(1, 3) }) }} />)
    expect(screen.queryByRole('navigation', { name: '결과 페이지' })).not.toBeInTheDocument()
    render(<ResultGrid state={{ kind: 'done', result: big({ pageId: null }) }} />)
    expect(screen.getByText('처음 1,000행만 표시합니다')).toBeInTheDocument()
    expect(api.queryCount).not.toHaveBeenCalled()
  })
})
