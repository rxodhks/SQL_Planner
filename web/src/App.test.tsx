import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from './api'
import App from './App'

vi.mock('./api')

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.getSession).mockResolvedValue({ connected: false })
})

describe('App layout', () => {
  it('renders every panel of the main screen', () => {
    render(<App />)
    for (const name of ['SQL 입력', '변화', '결과', '테이블', '관계도']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument()
    }
  })
})

describe('App session header', () => {
  it('shows a disconnected state with run, commit and rollback disabled', async () => {
    render(<App />)
    const header = screen.getByRole('banner')
    expect(await within(header).findByText('연결 안 됨')).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: /^연결$/ })).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: /실행/ })).toBeDisabled()
    expect(within(header).getByRole('button', { name: '커밋' })).toBeDisabled()
    expect(within(header).getByRole('button', { name: '롤백' })).toBeDisabled()
  })

  it('shows the engine and label after connecting', async () => {
    vi.mocked(api.connect).mockResolvedValue({ connected: true, engine: 'ORACLE', label: 'scott@localhost:1521/XE' })
    render(<App />)
    const header = screen.getByRole('banner')
    await userEvent.click(await within(header).findByRole('button', { name: /^연결$/ }))
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '연결' }))
    expect(await within(header).findByText('ORACLE')).toBeInTheDocument()
    expect(within(header).getByText('scott@localhost:1521/XE')).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: '커밋' })).toBeEnabled()
    expect(within(header).getByRole('button', { name: '롤백' })).toBeEnabled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('restores an existing session on load', async () => {
    vi.mocked(api.getSession).mockResolvedValue({ connected: true, engine: 'ORACLE', label: 'scott@db:1521/ORCL' })
    render(<App />)
    expect(await within(screen.getByRole('banner')).findByText('scott@db:1521/ORCL')).toBeInTheDocument()
  })
})

describe('App query run', () => {
  async function connected() {
    vi.mocked(api.getSession).mockResolvedValue({ connected: true, engine: 'ORACLE', label: 'scott@localhost:1521/XE' })
    render(<App />)
    await within(screen.getByRole('banner')).findByText('ORACLE')
  }

  it('runs the editor SQL and shows the result', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({
      columns: ['DUMMY'],
      rows: [['X']],
      truncated: false,
      updateCount: null,
      elapsedMs: 5,
    })
    await connected()
    await userEvent.click(screen.getByRole('button', { name: /실행/ }))
    expect(api.runQuery).toHaveBeenCalledWith('SELECT * FROM dual')
    const results = screen.getByRole('region', { name: '결과' })
    expect(await within(results).findByRole('cell', { name: 'X' })).toBeInTheDocument()
  })

  it('disables run while a query is running', async () => {
    vi.mocked(api.runQuery).mockReturnValue(new Promise(() => {}))
    await connected()
    await userEvent.click(screen.getByRole('button', { name: /실행/ }))
    expect(screen.getByRole('button', { name: /실행/ })).toBeDisabled()
    expect(screen.getByText('실행 중…')).toBeInTheDocument()
  })

  it('shows the error and allows running again', async () => {
    vi.mocked(api.runQuery).mockRejectedValueOnce(new Error('ORA-00942: table or view does not exist'))
    await connected()
    await userEvent.click(screen.getByRole('button', { name: /실행/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('ORA-00942')
    expect(screen.getByRole('button', { name: /실행/ })).toBeEnabled()
  })
})

describe('App run without a connection', () => {
  it('tells the user to connect first when Ctrl+Enter is pressed', async () => {
    render(<App />)
    await within(screen.getByRole('banner')).findByText('연결 안 됨')
    await userEvent.click(screen.getByRole('textbox', { name: 'SQL 입력창' }))
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
    expect(await screen.findByRole('alert')).toHaveTextContent('먼저 데이터베이스에 연결하세요')
    expect(api.runQuery).not.toHaveBeenCalled()
  })
})
