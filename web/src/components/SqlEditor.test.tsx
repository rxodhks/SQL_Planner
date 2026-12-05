import { completionStatus, currentCompletions, startCompletion } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import SqlEditor, { runTarget } from './SqlEditor'

describe('runTarget', () => {
  const doc = 'SELECT 1 FROM dual;\nSELECT 2 FROM dual'

  it('without a selection runs the statement at the cursor', () => {
    expect(runTarget(doc, doc.length, doc.length)).toEqual({ text: 'SELECT 2 FROM dual', offset: 20 })
    expect(runTarget(doc, 3, 3)).toEqual({ text: 'SELECT 1 FROM dual', offset: 0 })
  })

  it('runs only the selected text, even if selected backwards', () => {
    expect(runTarget(doc, 20, 28)).toEqual({ text: 'SELECT 2', offset: 20 })
    expect(runTarget(doc, 28, 20)).toEqual({ text: 'SELECT 2', offset: 20 })
  })

  it('runs everything as a script when asked', () => {
    expect(runTarget(doc, 3, 3, true)).toEqual({ text: doc, offset: 0 })
  })

  it('has nothing to run in an empty editor', () => {
    expect(runTarget('  \n', 1, 1)).toBeNull()
  })
})

describe('SqlEditor', () => {
  it('shows the given SQL in an editable code area', () => {
    render(<SqlEditor value="SELECT 1 FROM dual" onChange={() => {}} onRun={() => {}} />)
    expect(screen.getByRole('textbox', { name: 'SQL 입력창' })).toHaveTextContent('SELECT 1 FROM dual')
  })
  it('테이블·컬럼을 자동완성으로 제안한다(지금 DB 정보는 바뀌면 바로 반영)', async () => {
    let data = { tables: [{ name: 'EMP', columns: [{ name: 'EMP_ID', type: 'NUMBER' }] }], relations: [], engine: 'H2' }
    const sql = 'SELECT e. FROM emp e'
    const { container } = render(
      <SqlEditor value={sql} onChange={() => {}} onRun={() => {}} completion={() => data} />,
    )
    const view = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
    view.dispatch({ selection: { anchor: 'SELECT e.'.length } })
    startCompletion(view)
    await waitFor(() => expect(currentCompletions(view.state).map((c) => c.label)).toContain('EMP_ID'))
    data = { ...data, tables: [{ name: 'EMP', columns: [{ name: 'EMP_ID', type: 'NUMBER' }, { name: 'HIRED', type: 'DATE' }] }] }
    startCompletion(view)
    await waitFor(() => expect(currentCompletions(view.state).map((c) => c.label)).toContain('HIRED'))
  })

  describe('Tab', () => {
    const setup = (sql: string, at: number) => {
      let text = sql
      const { container } = render(
        <SqlEditor
          value={sql}
          onChange={(v) => (text = v)}
          onRun={() => {}}
          completion={() => ({ tables: [{ name: 'EMP', columns: [{ name: 'EMP_ID', type: 'NUMBER' }] }], relations: [], engine: 'H2' })}
        />,
      )
      const view = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!
      view.focus()
      view.dispatch({ selection: { anchor: at } })
      return { view, text: () => text }
    }
    const tab = (view: EditorView) =>
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true }))

    it('자동완성 목록이 떠 있으면 Tab은 고른 항목을 넣는다(들여쓰기하지 않는다)', async () => {
      const { view, text } = setup('SELECT e.EMP_ FROM emp e', 'SELECT e.EMP_'.length)
      startCompletion(view)
      await waitFor(() => expect(completionStatus(view.state)).toBe('active'))
      await waitFor(() => expect(currentCompletions(view.state).map((c) => c.label)).toContain('EMP_ID'))
      // 목록이 뜬 직후(75ms)의 키는 CodeMirror가 실수로 고르지 않게 무시하므로, 사람이 누르는 것처럼 조금 뒤에 누른다
      await new Promise((r) => setTimeout(r, 100))
      tab(view)
      expect(view.state.doc.toString()).toBe('SELECT e.EMP_ID FROM emp e')
      expect(text()).toBe('SELECT e.EMP_ID FROM emp e')
      expect(completionStatus(view.state)).toBeNull()
    })

    it('자동완성 목록이 없으면 Tab은 그대로 들여쓴다', () => {
      const { view } = setup('SELECT 1\nFROM dual', 'SELECT 1\n'.length)
      expect(completionStatus(view.state)).toBeNull()
      tab(view)
      expect(view.state.doc.toString()).toBe('SELECT 1\n  FROM dual')
    })
  })
})
