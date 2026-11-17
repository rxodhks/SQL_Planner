import { useCallback, useEffect, useState } from 'react'
import { commit, disconnect, getSession, rollback, runQuery, type SessionState } from './api'
import ConnectionDialog from './components/ConnectionDialog'
import ResultGrid, { type ResultState } from './components/ResultGrid'
import SqlEditor, { sqlToRun } from './components/SqlEditor'

export default function App() {
  const [session, setSession] = useState<SessionState>({ connected: false })
  const [dialogOpen, setDialogOpen] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [sqlText, setSqlText] = useState('SELECT * FROM dual')
  const [selection, setSelection] = useState({ from: 0, to: 0 })
  const [result, setResult] = useState<ResultState>({ kind: 'idle' })
  const running = result.kind === 'running'

  async function run(sql: string) {
    if (running || sql.trim() === '') return
    if (!session.connected) {
      setResult({ kind: 'error', message: '먼저 데이터베이스에 연결하세요' })
      return
    }
    setResult({ kind: 'running' })
    try {
      setResult({ kind: 'done', result: await runQuery(sql) })
    } catch (e) {
      setResult({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  useEffect(() => {
    getSession()
      .then(setSession)
      .catch((e: unknown) => setStatus(e instanceof Error ? e.message : String(e)))
  }, [])

  const closeDialog = useCallback(() => setDialogOpen(false), [])

  async function act(action: () => Promise<unknown>, done: string) {
    try {
      await action()
      setStatus(done)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">SQL Planner</div>

        <div className="session">
          <span className={session.connected ? 'dot on' : 'dot'} aria-hidden="true" />
          {session.connected ? (
            <>
              <span className="session-engine">{session.engineLabel ?? session.engine}</span>
              <span className="muted">{session.label}</span>
            </>
          ) : (
            <span className="muted">연결 안 됨</span>
          )}
        </div>
        {session.connected ? (
          <>
            <button className="btn" onClick={() => setDialogOpen(true)}>
              엔진 변경
            </button>
            <button
              className="btn"
              onClick={() => act(() => disconnect().then(setSession), '연결을 해제했습니다')}
            >
              연결 해제
            </button>
          </>
        ) : (
          <button className="btn" onClick={() => setDialogOpen(true)}>
            연결
          </button>
        )}

        <div className="spacer" />
        <button
          className="btn btn-primary"
          disabled={!session.connected || running}
          onClick={() => run(sqlToRun(sqlText, selection.from, selection.to))}
        >
          <span>실행</span>
          <span className="kbd">Ctrl+Enter</span>
        </button>
        <button className="btn" disabled={!session.connected} onClick={() => act(commit, '커밋했습니다')}>
          커밋
        </button>
        <button className="btn" disabled={!session.connected} onClick={() => act(rollback, '롤백했습니다')}>
          롤백
        </button>
        <div className="spacer" />
      </header>

      <div className="body">
        <nav className="stripe" aria-label="도구 창" />

        <section className="side" aria-label="테이블">
          <h2 className="panel-title">테이블</h2>
          <p className="placeholder">이후 단계에서 추가됩니다</p>
        </section>

        <main className="center">
          <section className="editor-panel" aria-label="SQL 입력">
            <div className="panel-tabs">
              <span className="tab active">쿼리 1</span>
            </div>
            <SqlEditor
              value={sqlText}
              onChange={setSqlText}
              onRun={run}
              onSelectionChange={(from, to) => setSelection({ from, to })}
            />
          </section>
          <section className="canvas-panel" aria-label="변화">
            <h2 className="panel-title">변화</h2>
            <p className="placeholder">이후 단계에서 추가됩니다</p>
          </section>
          <section className="result-panel" aria-label="결과">
            <div className="panel-tabs">
              <span className="tab active">결과</span>
            </div>
            <ResultGrid state={result} />
          </section>
        </main>

        <section className="relations" aria-label="관계도">
          <h2 className="panel-title">관계도</h2>
          <p className="placeholder">이후 단계에서 추가됩니다</p>
        </section>
      </div>

      <footer className="statusbar">
        <span>{session.connected ? session.label : '연결 안 됨'}</span>
        <span role="status">{status}</span>
      </footer>

      <ConnectionDialog
        open={dialogOpen}
        onClose={closeDialog}
        onConnected={(s) => {
          setSession(s)
          setDialogOpen(false)
          setStatus(`${s.engineLabel ?? s.engine ?? ''}에 연결되었습니다`)
        }}
      />
    </div>
  )
}
