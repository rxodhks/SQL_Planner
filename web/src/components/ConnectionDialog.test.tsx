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

describe('ConnectionDialog', () => {
  it('starts with default host, port and service name', () => {
    renderDialog()
    expect(screen.getByLabelText('호스트')).toHaveValue('localhost')
    expect(screen.getByLabelText('포트')).toHaveValue(1521)
    expect(screen.getByLabelText('서비스 이름')).toHaveValue('XE')
    expect(screen.getByLabelText('비밀번호')).toHaveAttribute('type', 'password')
  })

  it('disables connect until a username is entered', async () => {
    renderDialog()
    expect(screen.getByRole('button', { name: '연결' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    expect(screen.getByRole('button', { name: '연결' })).toBeEnabled()
  })

  it('connects with the entered values and clears the password', async () => {
    vi.mocked(api.connect).mockResolvedValue({ connected: true, engine: 'ORACLE', label: 'scott@localhost:1521/XE' })
    const { onConnected } = renderDialog()
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    await userEvent.type(screen.getByLabelText('비밀번호'), 'tiger')
    await userEvent.click(screen.getByRole('button', { name: '연결' }))
    expect(api.connect).toHaveBeenCalledWith({
      host: 'localhost',
      port: 1521,
      serviceName: 'XE',
      username: 'scott',
      password: 'tiger',
    })
    expect(onConnected).toHaveBeenCalledWith({ connected: true, engine: 'ORACLE', label: 'scott@localhost:1521/XE' })
    expect(screen.getByLabelText('비밀번호')).toHaveValue('')
  })

  it('shows the database error and stays open', async () => {
    vi.mocked(api.connect).mockRejectedValue(new Error('ORA-01017: invalid username/password; logon denied'))
    const { onConnected, onClose } = renderDialog()
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    await userEvent.click(screen.getByRole('button', { name: '연결' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('ORA-01017: invalid username/password; logon denied')
    expect(onConnected).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('shows a busy, disabled button while connecting', async () => {
    let resolve: (s: api.SessionState) => void = () => {}
    vi.mocked(api.connect).mockReturnValue(new Promise((r) => (resolve = r)))
    renderDialog()
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    await userEvent.click(screen.getByRole('button', { name: '연결' }))
    expect(screen.getByRole('button', { name: '연결 중…' })).toBeDisabled()
    resolve({ connected: true, engine: 'ORACLE', label: 'x' })
  })

  it('renders nothing when closed', () => {
    render(<ConnectionDialog open={false} onClose={() => {}} onConnected={() => {}} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
