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

  const pageOf = (page: number, total: number) => {
    const start = page * 1000 + 1
    const n = Math.min(1000, total - page * 1000)
    return { columns: ['ID'], rows: rowsFrom(start, Math.max(n, 0)), page, hasMore: start + n - 1 < total }
  }
  const button = (name: string) => within(pager()).getByRole('button', { name })
  const pageInput = () => within(pager()).getByRole('spinbutton', { name: '페이지 번호' })

  it('맨 처음·100·10·1 앞, 1·10·100 뒤·맨 끝 버튼이 기호로 차례대로 놓임', async () => {
    vi.mocked(api.queryCount).mockResolvedValue({ total: 250_000 })
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    await waitFor(() => expect(within(pager()).getByText('/ 250')).toBeInTheDocument())
    const buttons = within(pager()).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      '첫 페이지', '100페이지 앞', '10페이지 앞', '이전 페이지', '다음 페이지', '10페이지 뒤', '100페이지 뒤', '마지막 페이지',
    ])
    expect(buttons.map((b) => b.textContent)).toEqual(['⇤', '⋘', '«', '‹', '›', '»', '⋙', '⇥'])
    // 기호만 보이므로 마우스를 올리면 뜻이 보인다
    expect(buttons.every((b) => b.getAttribute('title') === b.getAttribute('aria-label'))).toBe(true)
    // 첫 페이지에서는 앞으로 가는 버튼이 모두 꺼짐
    for (const name of ['첫 페이지', '100페이지 앞', '10페이지 앞', '이전 페이지']) expect(button(name)).toBeDisabled()
    for (const name of ['다음 페이지', '10페이지 뒤', '100페이지 뒤', '마지막 페이지']) expect(button(name)).toBeEnabled()
  })

  it('10·100페이지 뒤와 앞, 맨 끝과 맨 처음으로 이동', async () => {
    vi.mocked(api.queryCount).mockResolvedValue({ total: 250_000 })
    vi.mocked(api.queryPage).mockImplementation(async (_id, page) => pageOf(page, 250_000))
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    await waitFor(() => expect(within(pager()).getByText('/ 250')).toBeInTheDocument())

    await userEvent.click(button('10페이지 뒤'))
    await waitFor(() => expect(firstNumber()).toBe('10001'))
    expect(pageInput()).toHaveValue(11)

    await userEvent.click(button('100페이지 뒤'))
    await waitFor(() => expect(firstNumber()).toBe('110001'))
    expect(pageInput()).toHaveValue(111)

    await userEvent.click(button('10페이지 앞'))
    await waitFor(() => expect(firstNumber()).toBe('100001'))
    expect(pageInput()).toHaveValue(101)

    await userEvent.click(button('100페이지 앞'))
    await waitFor(() => expect(firstNumber()).toBe('1'))
    expect(pageInput()).toHaveValue(1)

    await userEvent.click(button('마지막 페이지'))
    await waitFor(() => expect(firstNumber()).toBe('249001'))
    expect(pageInput()).toHaveValue(250)
    for (const name of ['다음 페이지', '10페이지 뒤', '100페이지 뒤', '마지막 페이지']) expect(button(name)).toBeDisabled()

    await userEvent.click(button('첫 페이지'))
    await waitFor(() => expect(firstNumber()).toBe('1'))
    expect(api.queryPage).toHaveBeenCalledWith('p1', 249)
  })

  it('남은 페이지가 10·100보다 적으면 끝(또는 처음) 페이지까지만 이동', async () => {
    vi.mocked(api.queryCount).mockResolvedValue({ total: 5500 })
    vi.mocked(api.queryPage).mockImplementation(async (_id, page) => pageOf(page, 5500))
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    await waitFor(() => expect(within(pager()).getByText('/ 6')).toBeInTheDocument())
    await userEvent.click(button('10페이지 뒤'))
    expect(api.queryPage).toHaveBeenLastCalledWith('p1', 5)
    await waitFor(() => expect(pageInput()).toHaveValue(6))
    await userEvent.click(button('100페이지 앞'))
    await waitFor(() => expect(firstNumber()).toBe('1'))
  })

  it('전체 행 수를 모르면 마지막 페이지는 꺼지고, 10페이지 뒤가 끝을 지나면 그 자리에 머물며 알려 줌', async () => {
    vi.mocked(api.queryCount).mockRejectedValue(new Error('timeout'))
    vi.mocked(api.queryPage).mockImplementation(async (_id, page) => pageOf(page, 3500))
    render(<ResultGrid state={{ kind: 'done', result: big() }} />)
    await waitFor(() => expect(within(pager()).getByText('/ ?')).toBeInTheDocument())
    expect(button('마지막 페이지')).toBeDisabled()
    expect(button('10페이지 뒤')).toBeEnabled()
    await userEvent.click(button('10페이지 뒤'))
    expect(api.queryPage).toHaveBeenCalledWith('p1', 10)
    await waitFor(() => expect(within(pager()).getByRole('alert')).toHaveTextContent('11페이지는 없습니다'))
    expect(firstNumber()).toBe('1')
    expect(pageInput()).toHaveValue(1)
  })

  it('1,000행 이하이거나 나눌 수 없는 결과에는 페이지 표시가 없음', () => {
    render(<ResultGrid state={{ kind: 'done', result: big({ truncated: false, pageId: null, rows: rowsFrom(1, 3) }) }} />)
    expect(screen.queryByRole('navigation', { name: '결과 페이지' })).not.toBeInTheDocument()
    render(<ResultGrid state={{ kind: 'done', result: big({ pageId: null }) }} />)
    expect(screen.getByText('처음 1,000행만 표시합니다')).toBeInTheDocument()
    expect(api.queryCount).not.toHaveBeenCalled()
  })
})
