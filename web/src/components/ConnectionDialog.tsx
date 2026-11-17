import { useEffect, useId, useState, type FormEvent } from 'react'
import { connect, type ConnectRequest, type EngineKind, type SessionState } from '../api'
import { ENGINES } from '../engines'
import './ConnectionDialog.css'

type Props = {
  open: boolean
  onClose: () => void
  onConnected: (session: SessionState) => void
}

export default function ConnectionDialog({ open, onClose, onConnected }: Props) {
  const titleId = useId()
  const [engine, setEngine] = useState<EngineKind>('H2')
  const [host, setHost] = useState('localhost')
  const [port, setPort] = useState('1521')
  const [serviceName, setServiceName] = useState('XE')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onClose])

  if (!open) return null

  const isOracle = engine === 'ORACLE'
  const portNumber = Number(port)
  const oracleReady =
    username.trim() !== '' && host.trim() !== '' && serviceName.trim() !== '' && Number.isInteger(portNumber)
  const canSubmit = !busy && (!isOracle || oracleReady)

  function request(): ConnectRequest {
    if (!isOracle) return { engine }
    return {
      engine: 'ORACLE',
      host: host.trim(),
      port: portNumber,
      serviceName: serviceName.trim(),
      username: username.trim(),
      password,
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    try {
      const session = await connect(request())
      setPassword('')
      onConnected(session)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dialog-backdrop">
      <dialog open className="dialog" aria-labelledby={titleId} aria-modal="true">
        <form onSubmit={submit}>
          <h2 id={titleId} className="dialog-title">
            데이터베이스 연결
          </h2>

          <fieldset className="engines">
            <legend className="sr-only">엔진</legend>
            {ENGINES.map((e) => (
              <label key={e.kind} className={engine === e.kind ? 'engine selected' : 'engine'}>
                <input
                  type="radio"
                  name="engine"
                  value={e.kind}
                  checked={engine === e.kind}
                  onChange={() => {
                    setEngine(e.kind)
                    setError(null)
                  }}
                />
                <span className="engine-name">{e.label}</span>
                <span className="engine-hint">{e.hint}</span>
              </label>
            ))}
          </fieldset>

          {isOracle && (
            <>
              <div className="field-row">
                <label className="field">
                  <span>호스트</span>
                  <input value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" />
                </label>
                <label className="field field-port">
                  <span>포트</span>
                  <input type="number" value={port} onChange={(e) => setPort(e.target.value)} />
                </label>
              </div>
              <label className="field">
                <span>서비스 이름</span>
                <input value={serviceName} onChange={(e) => setServiceName(e.target.value)} autoComplete="off" />
              </label>
              <label className="field">
                <span>사용자 이름</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
              </label>
              <label className="field">
                <span>비밀번호</span>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                />
              </label>
            </>
          )}

          {error && (
            <p role="alert" className="dialog-error">
              {error}
            </p>
          )}

          <div className="dialog-actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              취소
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {busy ? '연결 중…' : '연결'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}
