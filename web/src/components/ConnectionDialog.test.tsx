import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import ConnectionDialog from './ConnectionDialog'

vi.mock('../api')

beforeEach(() => vi.resetAllMocks())

function renderDialog() {
  const onConnected = vi.fn()
  const onClose = vi.fn()
  render(<ConnectionDialog open onClose={onClose} onConnected={onConnected} />)
  return { onConnected, onClose }
}

const connectButton = () => screen.getByRole('button', { name: '연결' })

describe('ConnectionDialog engine choice', () => {
  it('starts on the built-in H2 engine with no connection fields', () => {
    renderDialog()
    expect(screen.getByRole('radio', { name: /내장 H2 · 오라클식/ })).toBeChecked()
    expect(screen.queryByLabelText('호스트')).not.toBeInTheDocument()
    expect(connectButton()).toBeEnabled()
  })

  it('connects to built-in DuckDB without credentials', async () => {
    vi.mocked(api.connect).mockResolvedValue({ connected: true, engine: 'DUCKDB', engineLabel: '내장 DuckDB · 분석용' })
    const { onConnected } = renderDialog()
    await userEvent.click(screen.getByRole('radio', { name: /내장 DuckDB · 분석용/ }))
    await userEvent.click(connectButton())
    expect(api.connect).toHaveBeenCalledWith({ engine: 'DUCKDB' })
    expect(onConnected).toHaveBeenCalled()
  })

  it('shows Oracle fields with defaults when Oracle is chosen', async () => {
    renderDialog()
    await userEvent.click(screen.getByRole('radio', { name: /^오라클/ }))
    expect(screen.getByLabelText('호스트')).toHaveValue('localhost')
    expect(screen.getByLabelText('포트')).toHaveValue(1521)
    expect(screen.getByLabelText('서비스 이름')).toHaveValue('XE')
    expect(screen.getByLabelText('비밀번호')).toHaveAttribute('type', 'password')
    expect(connectButton()).toBeDisabled()
  })
})

describe('ConnectionDialog Oracle', () => {
  async function chooseOracle() {
    await userEvent.click(screen.getByRole('radio', { name: /^오라클/ }))
  }

  it('connects with the entered values and clears the password', async () => {
    vi.mocked(api.connect).mockResolvedValue({ connected: true, engine: 'ORACLE', label: 'scott@localhost:1521/XE' })
    const { onConnected } = renderDialog()
    await chooseOracle()
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    await userEvent.type(screen.getByLabelText('비밀번호'), 'tiger')
    await userEvent.click(connectButton())
    expect(api.connect).toHaveBeenCalledWith({
      engine: 'ORACLE',
      host: 'localhost',
      port: 1521,
      serviceName: 'XE',
      username: 'scott',
      password: 'tiger',
    })
    expect(onConnected).toHaveBeenCalled()
    expect(screen.getByLabelText('비밀번호')).toHaveValue('')
  })

  it('shows the database error and stays open', async () => {
    vi.mocked(api.connect).mockRejectedValue(new Error('ORA-01017: invalid username/password; logon denied'))
    const { onConnected, onClose } = renderDialog()
    await chooseOracle()
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    await userEvent.click(connectButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('ORA-01017')
    expect(onConnected).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('shows a busy, disabled button while connecting', async () => {
    vi.mocked(api.connect).mockReturnValue(new Promise(() => {}))
    renderDialog()
    await userEvent.click(connectButton())
    expect(screen.getByRole('button', { name: '연결 중…' })).toBeDisabled()
  })

  it('renders nothing when closed', () => {
    render(<ConnectionDialog open={false} onClose={() => {}} onConnected={() => {}} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
