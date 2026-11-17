import { useId, useState, type FormEvent } from 'react'
import { cancelImport, importCsv, type ColumnType, type ImportPreview, type ImportResult } from '../api'
import { COLUMN_TYPES, DELIMITER_LABELS } from '../columnTypes'
import './ConnectionDialog.css'
import './ImportDialog.css'

export type ImportState =
  | { kind: 'loading'; fileName: string }
  | { kind: 'ready'; preview: ImportPreview }
  | { kind: 'failed'; fileName: string; message: string }

type Props = {
  state: ImportState
  onClose: () => void
  onImported: (result: ImportResult) => void
}

const nf = new Intl.NumberFormat('ko-KR')

export default function ImportDialog({ state, onClose, onImported }: Props) {
  const titleId = useId()
  const preview = state.kind === 'ready' ? state.preview : null
  const [tableName, setTableName] = useState(preview?.tableName ?? '')
  const [columns, setColumns] = useState(preview?.columns.map((c) => ({ name: c.name, type: c.type })) ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function cancel() {
    if (preview) {
      try {
        await cancelImport(preview.id)
      } catch {
        // 서버가 다음 시작 때 정리한다.
      }
    }
    onClose()
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!preview || busy) return
    setBusy(true)
    setError(null)
    try {
      onImported(await importCsv(preview.id, { tableName, columns }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  function setColumn(i: number, change: Partial<{ name: string; type: ColumnType }>) {
    setColumns((prev) => prev.map((c, j) => (j === i ? { ...c, ...change } : c)))
  }

  return (
    <div className="dialog-backdrop">
      <dialog open className="dialog import-dialog" aria-labelledby={titleId} aria-modal="true">
        <h2 id={titleId} className="dialog-title">
          CSV 가져오기
        </h2>

        {state.kind === 'loading' && <p className="muted">{state.fileName} 읽는 중…</p>}

        {state.kind === 'failed' && (
          <>
            <p className="muted">{state.fileName}</p>
            <p role="alert" className="dialog-error">
              {state.message}
            </p>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={onClose}>
                닫기
              </button>
            </div>
          </>
        )}

        {preview && (
          <form onSubmit={submit}>
            <p className="import-info">
              <span>{preview.fileName}</span>
              <span className="muted">
                {preview.encoding} · {DELIMITER_LABELS[preview.delimiter] ?? preview.delimiter} 구분 ·{' '}
                {nf.format(preview.rowCount)}행
              </span>
            </p>

            <label className="field">
              <span>테이블 이름</span>
              <input value={tableName} onChange={(e) => setTableName(e.target.value)} autoComplete="off" />
            </label>

            <div className="import-columns">
              {preview.columns.map((c, i) => (
                <div className="import-column" key={i}>
                  <span className="import-source" title={c.sourceName}>
                    {c.sourceName || `(${i + 1}번째)`}
                  </span>
                  <input
                    aria-label={`${c.sourceName} 컬럼 이름`}
                    value={columns[i]?.name ?? ''}
                    onChange={(e) => setColumn(i, { name: e.target.value })}
                    autoComplete="off"
                  />
                  <select
                    aria-label={`${c.sourceName} 타입`}
                    value={columns[i]?.type ?? c.type}
                    onChange={(e) => setColumn(i, { type: e.target.value as ColumnType })}
                  >
                    {COLUMN_TYPES.map((t) => (
                      <option key={t.type} value={t.type}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="import-sample">
              <table className="grid">
                <thead>
                  <tr>
                    {columns.map((c, i) => (
                      <th scope="col" key={i}>
                        {c.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((row, r) => (
                    <tr key={r}>
                      {row.map((v, i) =>
                        v === null ? (
                          <td key={i} className="null">
                            NULL
                          </td>
                        ) : (
                          <td key={i}>{v}</td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="muted import-note">가져오면 바로 저장(커밋)됩니다</p>

            {error && (
              <p role="alert" className="dialog-error">
                {error}
              </p>
            )}

            <div className="dialog-actions">
              <button type="button" className="btn" onClick={cancel} disabled={busy}>
                취소
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || tableName.trim() === ''}>
                {busy ? '가져오는 중…' : '가져오기'}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  )
}
