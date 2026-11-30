import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import TableProfileView from './TableProfile'

vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), profileTable: vi.fn(), profileValues: vi.fn() }))

const profile: api.TableProfile = {
  table: 'ORDERS',
  rows: 1234567,
  elapsedMs: 38,
  committedOnly: false,
  columns: [
    { name: 'ORDER_ID', type: 'NUMBER', nulls: 0, distinct: 1234567, min: 1, max: 1234567, avg: '617284', key: true, error: null },
    { name: 'CITY', type: 'VARCHAR2(20)', nulls: 123457, distinct: 3, min: '부산', max: '서울', avg: null, key: false, error: null },
    { name: 'MEMO', type: 'CLOB', nulls: 10, distinct: null, min: null, max: null, avg: null, key: false, error: 'ORA-22849: type CLOB is not supported for this function' },
  ],
}
const values: api.ProfileValues = {
  column: 'CITY',
  rows: 1234567,
  groups: 4,
  elapsedMs: 21,
  text: null,
  values: [
    { value: '서울', count: 800000 },
    { value: '부산', count: 300000 },
    { value: null, count: 123457 },
    { value: '대구', count: 11110 },
  ],
}
const region = () => screen.getByRole('region', { name: 'ORDERS 프로필' })
const row = (name: string) => within(region()).getByRole('row', { name })

describe('TableProfile', () => {
  beforeEach(() => {
    vi.mocked(api.profileTable).mockResolvedValue(profile)
    vi.mocked(api.profileValues).mockResolvedValue(values)
  })
  afterEach(() => vi.resetAllMocks())

  it('전체 행 수·컬럼 수·DB 계산 시간과 키가 될 수 있는 컬럼을 요약한다', async () => {
    render(<TableProfileView table="ORDERS" version={0} engine="ORACLE" />)
    await within(region()).findByText(/1,234,567행/)
    const text = region().textContent ?? ''
    expect(api.profileTable).toHaveBeenCalledWith('ORDERS')
    expect(text).toContain('컬럼 3개')
    expect(text).toContain('DB가 전체 데이터로 정확히 셌습니다 · 38ms')
    expect(text).toContain('키 후보: ORDER_ID')
    expect(text).toContain("오라클은 빈 문자열('')을 NULL로 셉니다")
  })

  it('컬럼마다 타입·NULL 수와 비율·서로 다른 값·최솟값·최댓값·평균을 DB가 준 값 그대로', async () => {
    render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    await within(region()).findByText(/1,234,567행/)
    const cells = (name: string) => within(row(name)).getAllByRole('cell').map((c) => c.textContent)
    expect(cells('ORDER_ID')).toEqual(['ORDER_ID키 후보NUMBER', '0 (0%)', '1,234,567', '1', '1234567', '617284'])
    expect(cells('CITY')).toEqual(['CITY' + 'VARCHAR2(20)', '123,457 (10%)', '3', '부산', '서울', ''])
    expect(within(row('CITY')).getByRole('meter', { name: 'CITY NULL 비율' })).toHaveAttribute('aria-valuenow', '123457')
    expect(region().textContent).not.toContain("오라클은 빈 문자열")
  })

  it('DB가 거절한 집계는 비우고 이유를 보여 준다', async () => {
    render(<TableProfileView table="ORDERS" version={0} engine="ORACLE" />)
    await within(region()).findByText(/1,234,567행/)
    expect(within(row('MEMO')).getAllByRole('cell')[1].textContent).toBe('10 (0.1% 미만)')
    expect(region().textContent).toContain('MEMO: ORA-22849: type CLOB is not supported for this function')
  })

  it('컬럼을 누르면 그때 자주 나오는 값을 묻고, 개수와 나머지를 보여 준다', async () => {
    render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    await within(region()).findByText(/1,234,567행/)
    expect(api.profileValues).not.toHaveBeenCalled()
    await userEvent.click(within(row('CITY')).getByRole('button', { name: 'CITY' }))
    const list = await within(region()).findByRole('list', { name: 'CITY 자주 나오는 값' })
    expect(api.profileValues).toHaveBeenCalledWith('ORDERS', 'CITY')
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '서울800,000행 (65%)',
      '부산300,000행 (24%)',
      'NULL123,457행 (10%)',
      '대구11,110행 (0.9%)',
    ])
    // 다시 누르면 접는다
    await userEvent.click(within(row('CITY')).getByRole('button', { name: 'CITY' }))
    expect(within(region()).queryByRole('list', { name: 'CITY 자주 나오는 값' })).toBeNull()
  })

  it('보여 준 값 말고도 값이 더 있으면 몇 가지·몇 행인지 알린다', async () => {
    vi.mocked(api.profileValues).mockResolvedValue({ ...values, groups: 9, values: values.values.slice(0, 2) })
    render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    await within(region()).findByText(/1,234,567행/)
    await userEvent.click(within(row('CITY')).getByRole('button', { name: 'CITY' }))
    await within(region()).findByText('그 밖의 값 7가지 · 134,567행')
  })

  it('데이터가 바뀌면 다시 센다', async () => {
    const { rerender } = render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    await within(region()).findByText(/1,234,567행/)
    rerender(<TableProfileView table="ORDERS" version={1} engine="H2" />)
    await within(region()).findByText(/1,234,567행/)
    expect(api.profileTable).toHaveBeenCalledTimes(2)
  })

  it('세는 중·오류(시간 초과 포함)를 알리고 어림값은 보여 주지 않는다', async () => {
    vi.mocked(api.profileTable).mockReturnValue(new Promise(() => {}))
    const { unmount } = render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    expect(region().textContent).toContain('DB가 전체 데이터를 세는 중')
    unmount()
    vi.mocked(api.profileTable).mockRejectedValue(new api.ApiError('정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다', null, true))
    render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    await within(region()).findByText(/프로필을 만들지 못했습니다: 정해 둔 시간 안에/)
    expect(within(region()).queryByRole('table')).toBeNull()
  })

  it('커밋하지 않은 변경은 빼고 셌으면 알린다', async () => {
    vi.mocked(api.profileTable).mockResolvedValue({ ...profile, committedOnly: true })
    render(<TableProfileView table="ORDERS" version={0} engine="DUCKDB" />)
    await within(region()).findByText(/커밋하지 않은 변경은 빼고 셌습니다/)
  })

  it('글자 컬럼은 앞뒤 공백 행 수와 대소문자만 다른 값 묶음을 알리고, 공백이 있는 값은 따옴표로 보여 준다', async () => {
    vi.mocked(api.profileValues).mockResolvedValue({
      ...values,
      values: [{ value: 'Seoul', count: 2 }, { value: ' Busan', count: 1 }],
      groups: 2,
      text: { padded: 1, caseGroups: 3, caseExample: ['SEOUL', 'Seoul'] },
    })
    render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    await within(region()).findByText(/1,234,567행/)
    await userEvent.click(within(row('CITY')).getByRole('button', { name: 'CITY' }))
    const list = await within(region()).findByRole('list', { name: 'CITY 자주 나오는 값' })
    expect(within(list).getAllByRole('listitem')[1].textContent).toContain("' Busan'")
    const checks = within(region()).getByRole('list', { name: 'CITY 값 검사' })
    expect(within(checks).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '앞뒤에 공백이 있는 값: 1행',
      "대소문자만 다른 값: 3묶음 (예: 'SEOUL' · 'Seoul')",
    ])
  })

  it('문제가 없으면 없다고, 글자 컬럼이 아니면 검사 줄을 보이지 않는다', async () => {
    vi.mocked(api.profileValues).mockResolvedValueOnce({ ...values, text: { padded: 0, caseGroups: 0, caseExample: null } })
    render(<TableProfileView table="ORDERS" version={0} engine="H2" />)
    await within(region()).findByText(/1,234,567행/)
    await userEvent.click(within(row('CITY')).getByRole('button', { name: 'CITY' }))
    const checks = await within(region()).findByRole('list', { name: 'CITY 값 검사' })
    expect(checks.textContent).toContain('앞뒤에 공백이 있는 값: 없음')
    expect(checks.textContent).toContain('대소문자만 다른 값: 없음')
    await userEvent.click(within(row('ORDER_ID')).getByRole('button', { name: 'ORDER_ID' }))
    await within(region()).findByRole('list', { name: 'ORDER_ID 자주 나오는 값' })
    expect(within(region()).queryByRole('list', { name: 'ORDER_ID 값 검사' })).toBeNull()
  })
})
